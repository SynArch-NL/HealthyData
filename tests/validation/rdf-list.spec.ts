import { Parser } from 'n3';
import { describe, expect, it } from 'vitest';

import {
  type CoreTerm,
  type CoreTriple,
  shapeNodes,
} from '../../src/validation/shacl/core-dataset';
import { analyzeShapes } from '../../src/validation/shacl/core-read-patterns';
import {
  type ListGraph,
  listDefect,
  listMembers,
  walkList,
} from '../../src/validation/shacl/rdf-list';
import { RDF_NIL } from '../../src/validation/shacl/shacl.constants';
import { factory, type Term } from '../../src/validation/shacl/worker/engine';
import { checkShapes, shapeStructure } from '../../src/validation/shacl/worker/shapes';

// The one walk of an RDF list (rdf-list.ts) and its one tolerance for a malformed list, which the
// shape check and the structure of the validation worker, the read analysis and the shape triples
// that HD reads share (#141).

const EX = 'https://rdf-list.test/';
const PREFIXES = `@prefix sh: <http://www.w3.org/ns/shacl#>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. @prefix ex: <${EX}>.`;

function triples(turtle: string): CoreTriple[] {
  return new Parser().parse(PREFIXES + turtle).map((quad, index) => ({
    id: String(index + 1),
    subject: { type: 'iri', value: quad.subject.value },
    predicate: { type: 'iri', value: quad.predicate.value },
    object:
      quad.object.termType === 'Literal'
        ? { type: 'literal', value: quad.object.value, datatype: quad.object.datatype.value }
        : { type: 'iri', value: quad.object.value },
  }));
}

function graphOf(list: readonly CoreTriple[]): ListGraph<CoreTerm> {
  return {
    objects: (node, predicate) =>
      list
        .filter(
          (t) =>
            t.subject.type === 'iri' &&
            t.subject.value === node.value &&
            t.predicate.value === predicate,
        )
        .map((t) => t.object),
    isLiteral: (term) => term.type === 'literal',
  };
}

const ex = (name: string): CoreTerm => ({ type: 'iri', value: EX + name });
const local = (term: { value: string }) => term.value.replace(EX, '');
function walk(turtle: string, head = 'l1', walked?: Set<string>) {
  const result = walkList(ex(head), graphOf(triples(turtle)), walked);
  return {
    nodes: result.nodes.map(({ node }) => local(node)),
    end: result.end,
    defect: listDefect(result),
    members: listMembers(result).map(local),
  };
}

describe('the walk of an RDF list', () => {
  it('walks a well-formed list to rdf:nil', () => {
    expect(
      walk('ex:l1 rdf:first ex:a; rdf:rest ex:l2. ex:l2 rdf:first "b"; rdf:rest rdf:nil.'),
    ).toEqual({
      nodes: ['l1', 'l2'],
      end: { at: 'nil' },
      defect: undefined,
      members: ['a', 'b'],
    });
    const empty = walkList({ type: 'iri', value: RDF_NIL }, graphOf([]));
    expect(empty).toEqual({ nodes: [], end: { at: 'nil' } });
    expect(listDefect(empty)).toBeUndefined();
  });

  it('follows the first rdf:rest of a node in the order of the triples, past a malformed node', () => {
    const forward = walk(
      'ex:l1 rdf:first ex:a; rdf:rest ex:l2. ex:l1 rdf:rest ex:l3. ex:l2 rdf:first ex:b; rdf:rest rdf:nil. ex:l3 rdf:first ex:c; rdf:rest rdf:nil.',
    );
    expect(forward).toMatchObject({ nodes: ['l1', 'l2'], end: { at: 'nil' }, members: ['a', 'b'] });
    expect(forward.defect).toEqual({ kind: 'malformed', node: ex('l1') });
    expect(
      walk(
        'ex:l1 rdf:first ex:a; rdf:rest ex:l3. ex:l1 rdf:rest ex:l2. ex:l2 rdf:first ex:b; rdf:rest rdf:nil. ex:l3 rdf:first ex:c; rdf:rest rdf:nil.',
      ),
    ).toMatchObject({ nodes: ['l1', 'l3'], members: ['a', 'c'] });
  });

  it('takes the first rdf:first as the member of a node with two', () => {
    expect(walk('ex:l1 rdf:first ex:a, ex:b; rdf:rest rdf:nil.')).toMatchObject({
      members: ['a'],
      defect: { kind: 'malformed', node: ex('l1') },
    });
  });

  it('ends at a node without rdf:rest, which is malformed, and has no member for a node without rdf:first', () => {
    expect(walk('ex:l1 rdf:first ex:a; rdf:rest ex:l2. ex:l2 ex:p ex:q.')).toEqual({
      nodes: ['l1', 'l2'],
      end: { at: 'open' },
      defect: { kind: 'malformed', node: ex('l2') },
      members: ['a'],
    });
  });

  it('ends at a literal in place of a node, also at a literal that spells rdf:nil', () => {
    expect(walk('ex:l1 rdf:first ex:a; rdf:rest "ex:l2".')).toMatchObject({
      nodes: ['l1'],
      end: { at: 'literal' },
      defect: { kind: 'literal', term: { type: 'literal', value: 'ex:l2' } },
    });
    // Only the IRI rdf:nil ends a list (#264).
    const nil = { type: 'literal', value: RDF_NIL };
    expect(walk(`ex:l1 rdf:first ex:a; rdf:rest "${RDF_NIL}".`)).toMatchObject({
      nodes: ['l1'],
      end: { at: 'literal', term: nil },
      defect: { kind: 'literal', term: nil },
      members: ['a'],
    });
    const head = walkList<CoreTerm>({ type: 'literal', value: RDF_NIL }, graphOf([]));
    expect(head).toEqual({
      nodes: [],
      end: { at: 'literal', term: { type: 'literal', value: RDF_NIL } },
    });
  });

  it('ends at a cycle, and reports the first malformed node before it', () => {
    expect(
      walk('ex:l1 rdf:first ex:a; rdf:rest ex:l2. ex:l2 rdf:first ex:b; rdf:rest ex:l1.'),
    ).toEqual({
      nodes: ['l1', 'l2'],
      end: { at: 'walked', term: ex('l1') },
      defect: { kind: 'cycle' },
      members: ['a', 'b'],
    });
    expect(walk('ex:l1 rdf:first ex:a; rdf:rest ex:l2. ex:l2 rdf:rest ex:l1.').defect).toEqual({
      kind: 'malformed',
      node: ex('l2'),
    });
  });

  it('ends at a node of a set that the caller shares between walks, and tells the caller of each node before it goes on', () => {
    const list =
      'ex:l1 rdf:first ex:a; rdf:rest ex:l2. ex:l2 rdf:first ex:b; rdf:rest ex:l3. ex:l3 rdf:first ex:c; rdf:rest rdf:nil.';
    const walked = new Set([EX + 'l3']);
    expect(walk(list, 'l1', walked)).toMatchObject({
      nodes: ['l1', 'l2'],
      end: { at: 'walked', term: ex('l3') },
    });
    expect([...walked].map((value) => local({ value })).sort()).toEqual(['l1', 'l2', 'l3']);

    const reached: string[] = [];
    const shared = new Set<string>();
    const result = walkList(ex('l1'), graphOf(triples(list)), shared, ({ node }) => {
      reached.push(local(node));
      // What the caller walks from l1 reaches l2, which then ends this walk.
      if (local(node) === 'l1') shared.add(EX + 'l2');
    });
    expect(reached).toEqual(['l1']);
    expect(result.end).toEqual({ at: 'walked', term: ex('l2') });
  });
});

describe('the callers of the walk', () => {
  // A shape whose sh:in list has a node with two rdf:rest triples, and one whose list ends in a
  // literal: the worker refuses both; what each caller reaches is the same walk.
  const SHAPE =
    'ex:S sh:targetNode ex:x; sh:or ex:o1. ex:o1 rdf:first ex:A; rdf:rest rdf:nil. ex:A sh:in ex:l1.';
  const toQuad = (t: CoreTriple) => {
    const term = (c: CoreTerm): Term =>
      c.type === 'iri'
        ? factory.namedNode(c.value)
        : factory.literal(c.value, factory.namedNode(c.datatype!));
    return factory.quad(term(t.subject), term(t.predicate), term(t.object));
  };
  /** The nodes a caller returns, every one of them, by their local names. */
  const names = (found: Iterable<string>) =>
    [...found].map((node) => local({ value: node })).sort();
  const refusal = (list: readonly CoreTriple[]) => {
    try {
      checkShapes(factory.dataset(list.map(toQuad)));
    } catch (error) {
      return (error as Error).message;
    }
    return undefined;
  };

  it.each([
    [
      'two rdf:rest, the first to l2',
      'ex:l1 rdf:first ex:a; rdf:rest ex:l2. ex:l1 rdf:rest ex:l3. ex:l2 rdf:first ex:b; rdf:rest rdf:nil. ex:l3 rdf:first ex:c; rdf:rest rdf:nil.',
      ['l1', 'l2'],
      `Malformed RDF list at ${EX}l1`,
    ],
    [
      'two rdf:rest, the first to l3',
      'ex:l1 rdf:first ex:a; rdf:rest ex:l3. ex:l1 rdf:rest ex:l2. ex:l2 rdf:first ex:b; rdf:rest rdf:nil. ex:l3 rdf:first ex:c; rdf:rest rdf:nil.',
      ['l1', 'l3'],
      `Malformed RDF list at ${EX}l1`,
    ],
    [
      'a literal at the end',
      'ex:l1 rdf:first ex:a; rdf:rest ex:l2. ex:l2 rdf:first ex:b; rdf:rest "tail".',
      ['l1', 'l2'],
      'Malformed RDF list at the literal tail',
    ],
    [
      'a cycle',
      'ex:l1 rdf:first ex:a; rdf:rest ex:l2. ex:l2 rdf:first ex:b; rdf:rest ex:l1.',
      ['l1', 'l2'],
      'Cyclic RDF list',
    ],
  ])('%s', (_, list, nodes, message) => {
    const all = triples(`${SHAPE} ${list}`);
    expect(refusal(all)).toBe(message);
    expect(names(shapeStructure(all))).toEqual(['o1', ...nodes].sort());
    expect(names(shapeNodes(all))).toEqual(['A', 'S', 'o1', ...nodes].sort());
    // The analysis walks the lists of the logical shapes and paths, not that of sh:in; with this list
    // as that of sh:or, it gives up.
    expect(analyzeShapes(all)).toMatchObject({ incremental: true });
    const or = triples(`ex:S sh:targetNode ex:x; sh:or ex:l1. ${list.replaceAll('ex:a', 'ex:A')}`);
    expect(analyzeShapes(or)).toMatchObject({
      incremental: false,
      reason: message === 'Cyclic RDF list' ? 'cyclic RDF list' : 'malformed RDF list',
    });
  });

  // A node with two rdf:first, or with a literal rdf:rest before an IRI one: a caller that took every
  // rdf:first as a member, or followed the first rdf:rest that is an IRI, would reach nodes that the
  // others do not. As the list of sh:or, its members are shapes; as a sequence path, they are paths,
  // whose lists the worker's structure walks too. (The shape check of a path runs on the blank nodes
  // that the structure gives, so it is not asked here.)
  it.each([
    [
      'two rdf:first, the second with a list of its own',
      'ex:l1 rdf:first ex:a, ex:b; rdf:rest rdf:nil. ex:b rdf:first ex:c; rdf:rest rdf:nil.',
    ],
    [
      'a literal rdf:rest before ex:l2',
      'ex:l1 rdf:first ex:a; rdf:rest "x". ex:l1 rdf:rest ex:l2. ex:l2 rdf:first ex:b; rdf:rest rdf:nil.',
    ],
  ])('%s', (_, list) => {
    const or = triples(`ex:S sh:targetNode ex:x; sh:or ex:l1. ${list}`);
    expect(refusal(or)).toBe(`Malformed RDF list at ${EX}l1`);
    expect(names(shapeStructure(or))).toEqual(['l1']);
    expect(names(shapeNodes(or))).toEqual(['S', 'a', 'l1']);
    expect(analyzeShapes(or)).toMatchObject({ incremental: false, reason: 'malformed RDF list' });

    const path = triples(`ex:S sh:targetNode ex:x; sh:path ex:l1. ${list}`);
    expect(names(shapeStructure(path))).toEqual(['l1']);
    expect(names(shapeNodes(path))).toEqual(['S', 'l1']);
    expect(analyzeShapes(path)).toMatchObject({ incremental: false, reason: 'malformed RDF list' });
  });
});

describe('a list that ends in a literal spelled like rdf:nil', () => {
  // Only the IRI rdf:nil ends a list: the engine does not take a literal of that spelling for it, so
  // each caller of the walk treats the list as one that ends at a literal (#264).
  const LIST = `ex:l1 rdf:first ex:A; rdf:rest ex:l2. ex:l2 rdf:first ex:B; rdf:rest "${RDF_NIL}".`;
  const quad = (t: CoreTriple) => {
    const term = (c: CoreTerm): Term =>
      c.type === 'iri'
        ? factory.namedNode(c.value)
        : factory.literal(c.value, factory.namedNode(c.datatype!));
    return factory.quad(term(t.subject), term(t.predicate), term(t.object));
  };
  const checked = (list: readonly CoreTriple[]) => () =>
    checkShapes(factory.dataset(list.map(quad)));
  const names = (found: Iterable<string>) =>
    [...found].map((node) => local({ value: node })).sort();
  const shapes = (parameter: string) =>
    triples(`ex:S sh:targetNode ex:x; sh:${parameter} ex:l1. ${LIST}`);

  it('is refused by the shape check of the worker as a malformed list', () => {
    for (const parameter of ['in', 'or'])
      expect(checked(shapes(parameter)), parameter).toThrow(
        new Error(`Malformed RDF list at the literal ${RDF_NIL}`),
      );
  });

  it('ends the read analysis as a malformed list, as a list of shapes and as a path', () => {
    for (const parameter of ['or', 'path'])
      expect(analyzeShapes(shapes(parameter)), parameter).toMatchObject({
        incremental: false,
        reason: 'malformed RDF list',
      });
    const alternative = triples(
      `ex:S sh:targetNode ex:x; sh:path ex:p. ex:p sh:alternativePath ex:l1. ${LIST}`,
    );
    expect(analyzeShapes(alternative)).toMatchObject({
      incremental: false,
      reason: 'malformed RDF list',
    });
  });

  it('ends the read analysis as a malformed list when the literal stands in for the whole list', () => {
    const nil = `"${RDF_NIL}"`;
    for (const shape of [
      `ex:S sh:targetNode ex:x; sh:or ${nil}.`,
      `ex:S sh:targetNode ex:x; sh:path ex:p. ex:p sh:alternativePath ${nil}.`,
    ])
      expect(analyzeShapes(triples(shape)), shape).toMatchObject({
        incremental: false,
        reason: 'malformed RDF list',
      });
  });

  it('gives shapeNodes the nodes of the list up to the literal, as the structure of the worker', () => {
    for (const parameter of ['in', 'or', 'path']) {
      const all = shapes(parameter);
      expect(names(shapeStructure(all)), parameter).toEqual(['l1', 'l2']);
      const members = parameter === 'or' ? ['A', 'B'] : [];
      expect(names(shapeNodes(all)), parameter).toEqual([...members, 'S', 'l1', 'l2'].sort());
    }
  });
});
