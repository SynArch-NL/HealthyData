import { Parser, type Term } from 'n3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runAsSystem } from '../../src/common/request-context';
import type { TripleCreateInput, TripleValueInput } from '../../src/domain/triples/triple-values';
import type { CoreTriple } from '../../src/validation/shacl/core-dataset';
import {
  analyzeShapes,
  isShapeChange,
  type ReadPattern,
  readAnalysisBound,
} from '../../src/validation/shacl/core-read-patterns';
import { VALUE_KEY_MAX_LENGTH, ValueSet, valueDigest } from '../../src/validation/shacl/value-set';
import { InMemoryOneDb } from '../onedb-triples/in-memory-onedb.helper';
import { keysOf, longest } from './map-keys.helper';

// The read analysis of incremental validation runs on HD's main thread, outside the validation
// worker and its time limit. It collects each shape once per node that it applies at, and gives up
// above a bound on its work that grows with the shape triples, after which every write validates
// in full (#77).

const EX = 'https://read-analysis.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDF_TYPE = RDF + 'type';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const PREFIXES = `@prefix sh: <${SH}>. @prefix rdf: <${RDF}>. @prefix rdfs: <${RDFS}>. @prefix xsd: <${XSD}>. @prefix ex: <${EX}>. `;
/** The reason of an analysis that exceeds its bound, for `triples` shape triples. */
const bound = (triples: number) =>
  `the read analysis exceeds its bound of ${readAnalysisBound(triples)} units of work`;

/** Shapes as Turtle; blank nodes become IRIs, as HD stores them. */
function shapes(turtle: string): CoreTriple[] {
  const term = (value: Term) =>
    value.termType === 'Literal'
      ? { type: 'literal' as const, value: value.value, datatype: value.datatype.value }
      : {
          type: 'iri' as const,
          value: value.termType === 'BlankNode' ? 'urn:skolem:' + value.value : value.value,
        };
  return new Parser().parse(PREFIXES + turtle).map((quad, index) => ({
    id: String(index + 1),
    subject: term(quad.subject),
    predicate: term(quad.predicate),
    object: term(quad.object),
  }));
}

/** The Turtle of levels 0 to `depth - 1`. */
const levels = (depth: number, level: (index: number) => string) =>
  Array.from({ length: depth }, (_, index) => level(index)).join(' ');

/** The read of `predicate` after `count` forward steps along ex:p. */
const after = (count: number, predicate: string | undefined): ReadPattern => ({
  steps: Array.from({ length: count }, () => ({ predicate: EX + 'p', inverse: false })),
  predicate,
  inverse: false,
});

/** Analyses the shapes and checks that it took well under a second. */
function analyzeInTime(triples: CoreTriple[]) {
  const start = performance.now();
  const model = analyzeShapes(triples);
  expect(performance.now() - start).toBeLessThan(1000);
  return model;
}

const DEPTH = 30;

describe('the bound on the read analysis', () => {
  it('collects a shape that is reached twice at every level once per node', () => {
    const model = analyzeInTime(
      shapes(
        `ex:S sh:targetClass ex:A; sh:node ex:N0. ${levels(DEPTH, (i) => `ex:N${i} sh:and (ex:N${i + 1} ex:N${i + 1}).`)} ex:N${DEPTH} sh:class ex:B.`,
      ),
    );
    expect(model).toMatchObject({ incremental: true });
    expect(model.patterns).toEqual([after(0, undefined), after(0, RDF_TYPE)]);
  });

  it('collects a shape that is both the sh:node and the qualified value shape of a level once', () => {
    const model = analyzeInTime(
      shapes(
        `ex:S sh:targetClass ex:A; sh:property ex:P0. ${levels(DEPTH, (i) => `ex:P${i} sh:path ex:p; sh:node ex:P${i + 1}; sh:qualifiedValueShape ex:P${i + 1}; sh:qualifiedMinCount 1.`)} ex:P${DEPTH} sh:path ex:p; sh:class ex:B.`,
      ),
    );
    expect(model).toMatchObject({ incremental: true });
    // Every property shape is a root too, so each is collected at every depth up to its own.
    const reads = Array.from({ length: DEPTH + 1 }, (_, count) => [
      after(count, EX + 'p'),
      after(count + 1, RDF_TYPE),
    ]).flat();
    expect(model.patterns).toHaveLength(reads.length + 1);
    expect(model.patterns).toEqual(expect.arrayContaining([after(0, undefined), ...reads]));
  });

  it('collects the shape below an optional step once for each number of steps to it', () => {
    const model = analyzeInTime(
      shapes(
        `ex:S sh:targetClass ex:A; sh:property ex:P0. ${levels(DEPTH, (i) => `ex:P${i} sh:path [sh:zeroOrOnePath ex:p]; sh:property ex:P${i + 1}.`)} ex:P${DEPTH} sh:path [sh:zeroOrOnePath ex:p]; sh:class ex:B.`,
      ),
    );
    expect(model).toMatchObject({ incremental: true });
    const reads = [
      ...Array.from({ length: DEPTH + 1 }, (_, count) => after(count, EX + 'p')),
      ...Array.from({ length: DEPTH + 2 }, (_, count) => after(count, RDF_TYPE)),
    ];
    expect(model.patterns).toHaveLength(reads.length + 1);
    expect(model.patterns).toEqual(expect.arrayContaining([after(0, undefined), ...reads]));
  });

  // Each of these reads 2^n distinct step sequences: only a full validation stays bounded.
  it.each([
    [
      'an alternative path at every level of nested shapes',
      `ex:S sh:targetClass ex:A; sh:property ex:P0. ${levels(DEPTH, (i) => `ex:P${i} sh:path [sh:alternativePath (ex:p ex:q)]; sh:property ex:P${i + 1}.`)} ex:P${DEPTH} sh:path ex:p; sh:class ex:B.`,
    ],
    [
      'a sequence path of alternatives',
      `ex:S sh:targetClass ex:A; sh:property [sh:path (${levels(DEPTH, () => '[sh:alternativePath (ex:p ex:q)]')}); sh:class ex:B].`,
    ],
  ])('gives up on %s and names the bound', (_, turtle) => {
    const triples = shapes(turtle);
    expect(analyzeInTime(triples)).toEqual({
      incremental: false,
      reason: bound(triples.length),
      patterns: [],
      shapeSubjects: expect.any(ValueSet),
    });
  });

  it('collects a shape again at another node', () => {
    const model = analyzeShapes(
      shapes(
        'ex:S sh:targetClass ex:A; sh:property [sh:path ex:p; sh:node ex:N], [sh:path ex:q; sh:node ex:N]. ex:N sh:class ex:B.',
      ),
    );
    expect(model.patterns).toEqual(
      expect.arrayContaining([
        { steps: [{ predicate: EX + 'p', inverse: false }], predicate: RDF_TYPE, inverse: false },
        { steps: [{ predicate: EX + 'q', inverse: false }], predicate: RDF_TYPE, inverse: false },
      ]),
    );
  });

  // Each level of nesting counts the shapes around it, so a chain of nested shapes ends in the bound
  // before its recursion exhausts the stack.
  it('gives up on a chain of thousands of nested shapes', () => {
    const depth = 5000;
    const triples = shapes(
      `ex:S sh:targetClass ex:A; sh:node ex:N0. ${levels(depth, (i) => `ex:N${i} sh:node ex:N${i + 1}.`)} ex:N${depth} sh:class ex:B.`,
    );
    expect(analyzeInTime(triples)).toMatchObject({
      incremental: false,
      reason: bound(triples.length),
    });
  });

  // With the memo first, the shape at the node where it began would end the recursion as a shape
  // collected there before, and the analysis would not see the recursion.
  it('looks for a recursive shape before it looks among the shapes collected at the node', () => {
    expect(
      analyzeShapes(shapes('ex:S sh:targetClass ex:A; sh:node ex:T. ex:T sh:and (ex:S).')),
    ).toMatchObject({ incremental: false, reason: 'a recursive shape' });
  });

  /** Node shapes with property shapes of a datatype; `base` names a node shape that each shares. */
  const schema = (count: number, own: (index: number) => string[], base: string[] = []) =>
    [
      ...(base.length > 0 ? [`ex:Base a sh:NodeShape.`] : []),
      ...base.map((path) => `ex:Base sh:property [sh:path ${path}; sh:datatype xsd:string].`),
      ...Array.from({ length: count }, (_, index) =>
        [
          `ex:S${index} a sh:NodeShape; sh:targetClass ex:C${index}`,
          ...(base.length > 0 ? ['sh:node ex:Base'] : []),
          ...own(index).map((property) => `sh:property [${property}]`),
        ].join('; '),
      ).map((shape) => shape + '.'),
    ].join(' ');
  const properties = (paths: string[], extra = '') =>
    paths.map((path) => `sh:path ${path}; sh:datatype xsd:string${extra}`);
  const names = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => `ex:${prefix}${index}`);
  /** Five of ten paths, in turn. */
  const ownPaths = (index: number) =>
    Array.from({ length: 5 }, (_, step) => `ex:o${(index + step) % 10}`);

  // Their work grows with their size, and the bound with it.
  it.each([
    [
      '1,500 node shapes of 5 property shapes each',
      schema(1500, () => properties(names('p', 5), '; sh:maxCount 1')),
      6,
    ],
    [
      '1,000 node shapes that share a node shape of 50 property shapes',
      schema(1000, (index) => properties(ownPaths(index)), names('b', 50)),
      61,
    ],
    [
      '800 node shapes that share a node shape of 100 property shapes',
      schema(800, (index) => properties(ownPaths(index)), names('b', 100)),
      111,
    ],
  ])('analyses %s', (_, turtle, count) => {
    const triples = shapes(turtle);
    const model = analyzeInTime(triples);
    expect(model).toMatchObject({ incremental: true });
    expect(model.patterns).toHaveLength(count);
  });

  // A key that held the IRIs of a path would grow with their length and with the path.
  it('remembers shapes and read patterns by keys that do not grow with the length of an IRI', () => {
    const long = `${EX}${'x'.repeat(10_000)}`;
    const triples = shapes(
      `ex:S sh:targetClass ex:A; sh:property ex:P0. ${levels(DEPTH, (i) => `ex:P${i} sh:path <${long}>; sh:property ex:P${i + 1}.`)} ex:P${DEPTH} sh:path <${long}>; sh:class ex:B.`,
    );
    const given = new Set(
      triples.flatMap(({ subject, predicate, object }) => [
        subject.value,
        predicate.value,
        object.value,
      ]),
    );
    const { keys, result: model } = keysOf(() => analyzeShapes(triples));
    // Every string that the analysis keeps as a key and that is not a value of the triples.
    const made = keys.filter((key) => !given.has(key));
    expect(model).toMatchObject({ incremental: true });
    expect(model.patterns).toContainEqual({
      steps: Array.from({ length: DEPTH + 1 }, () => ({ predicate: long, inverse: false })),
      predicate: RDF_TYPE,
      inverse: false,
    });
    expect(made.length).toBeGreaterThan(DEPTH);
    expect(longest(made)).toBeLessThan(100);
  });
});

// The analysis keys its maps and sets by numbers, or by a value of at most VALUE_KEY_MAX_LENGTH
// characters or the digest of a longer one (value-set.ts), so that a lookup does not depend on the
// length of the other values. It numbers only the values that it follows.
describe('the keys of the read analysis', () => {
  const LENGTH = 20_000;
  /** `count` values of LENGTH characters that begin with `start` and differ in their last four. */
  const long = (count: number, start: string) =>
    Array.from(
      { length: count },
      (_, index) => start + 'x'.repeat(LENGTH - start.length - 4) + String(index).padStart(4, '0'),
    );
  const literals = (values: string[]) => values.map((value) => `"${value}"`);

  it('numbers no object that it does not follow', () => {
    const labels = long(5, 'label');
    const members = long(5, 'member');
    const required = long(5, 'required');
    const triples = shapes(
      `ex:A rdfs:subClassOf ex:B; ex:label ${literals(labels).join(', ')}. ex:S sh:targetClass ex:A; sh:property ex:P. ex:P sh:path ex:p; sh:in (${literals(members).join(' ')}); sh:hasValue ${literals(required).join(', ')}.`,
    );
    const { keys, result: model } = keysOf(() => analyzeShapes(triples));
    expect(model).toMatchObject({ incremental: true });
    expect(model.patterns).toEqual([after(0, undefined), after(0, EX + 'p')]);
    expect(longest(keys)).toBeLessThanOrEqual(VALUE_KEY_MAX_LENGTH);
    // Not by a digest either: the analysis gives them no number.
    const digests = new Set([...labels, ...members, ...required].map(valueDigest));
    expect(keys.filter((key) => digests.has(key))).toEqual([]);
  });

  it('walks a list by the numbers of its nodes', () => {
    const nodes = long(5, EX + 'node');
    const list = nodes
      .map(
        (node, index) =>
          `<${node}> rdf:first ex:M; rdf:rest ${nodes[index + 1] ? `<${nodes[index + 1]}>` : 'rdf:nil'}.`,
      )
      .join(' ');
    const triples = shapes(
      `ex:S sh:targetClass ex:A; sh:property [sh:path [sh:alternativePath (ex:q0 ex:q1 ex:q2)]; sh:node ex:R]. ex:R sh:and <${nodes[0]}>. ${list} ex:M sh:class ex:B.`,
    );
    const { keys, result: model } = keysOf(() => analyzeShapes(triples));
    expect(model).toMatchObject({ incremental: true });
    for (const step of ['q0', 'q1', 'q2'])
      expect(model.patterns).toContainEqual({
        steps: [{ predicate: EX + step, inverse: false }],
        predicate: RDF_TYPE,
        inverse: false,
      });
    expect(longest(keys)).toBeLessThanOrEqual(VALUE_KEY_MAX_LENGTH);
  });

  it('keys the subjects of the shape triples by short keys', () => {
    const classes = long(5, EX + 'class');
    const triples = shapes(
      `${classes.map((name) => `<${name}> rdfs:subClassOf ex:B.`).join(' ')} ex:S sh:targetClass ex:A; sh:class ex:B.`,
    );
    const { keys, result: model } = keysOf(() => analyzeShapes(triples));
    expect(model).toMatchObject({ incremental: true });
    expect([...model.shapeSubjects]).toEqual([...classes, EX + 'S']);
    expect(longest(keys)).toBeLessThanOrEqual(VALUE_KEY_MAX_LENGTH);
    // A change to the triples of such a subject changes the shapes; one of an IRI of the same
    // length that differs only in its last character does not.
    const change = (subject: string): CoreTriple => ({
      id: '0',
      subject: { type: 'iri', value: subject },
      predicate: { type: 'iri', value: EX + 'label' },
      object: { type: 'literal', value: 'x', datatype: XSD + 'string' },
    });
    const first = classes[0] ?? '';
    expect(
      [first, first.slice(0, -1) + 'y'].map((subject) => isShapeChange(change(subject), model)),
    ).toEqual([true, false]);
  });
});

// Each test below has a structure whose work only one part of the count takes above the bound:
// without that part, the analysis would stay below it, and its time or memory would not be in
// proportion to the units it counts.
describe('the work that the read analysis counts', () => {
  /** The Turtle of `count` terms. */
  const terms = (count: number, term: (index: number) => string) =>
    Array.from({ length: count }, (_, index) => term(index)).join(' ');
  /** A property shape whose path reaches `count` distinct nodes, with `constraints` there. */
  const atNodes = (count: number, constraints: string) =>
    `ex:S sh:targetClass ex:A; sh:property [sh:path [sh:alternativePath (${terms(count, (i) => `ex:q${i}`)})]; ${constraints}].`;
  const givesUp = (turtle: string) => {
    const triples = shapes(turtle);
    expect(analyzeInTime(triples)).toMatchObject({
      incremental: false,
      reason: bound(triples.length),
    });
  };

  it('the triples of a shape, each time that it collects the shape at a node', () => {
    givesUp(
      `${atNodes(200, 'sh:node ex:M')} ex:M sh:class ex:B; ex:note ${terms(1000, String).replaceAll(' ', ', ')}.`,
    );
  });

  it('one unit for a shape that it has collected at the node before', () => {
    givesUp(
      `ex:S sh:targetClass ex:A; sh:property [sh:path [sh:alternativePath (${terms(400, () => 'ex:p')})]; sh:and (${terms(400, () => 'ex:M')})]. ex:M sh:class ex:B.`,
    );
  });

  it('the steps of each read pattern that is new', () => {
    givesUp(
      `ex:S sh:targetClass ex:A; sh:property [sh:path (${terms(200, (i) => `ex:s${i}`)}); sh:node ex:N]. ex:N sh:property ${terms(1000, (i) => `ex:Q${i}`).replaceAll(' ', ', ')}. ${terms(1000, (i) => `ex:Q${i} sh:path ex:q${i}.`)}`,
    );
  });

  it('the steps of each step sequence that it builds', () => {
    givesUp(
      `${terms(12, (i) => `ex:P${i} sh:path ex:sequence.`)} ex:sequence rdf:first ex:s0; rdf:rest (${terms(149, (i) => `ex:s${i + 1}`)}).`,
    );
  });

  it('each path and path operand that it expands', () => {
    givesUp(
      `${atNodes(400, 'sh:node ex:P')} ex:P sh:path ${'[sh:inversePath '.repeat(500)}ex:p${']'.repeat(500)}.`,
    );
  });

  it('the nodes of each RDF list that it walks', () => {
    givesUp(
      `${atNodes(400, 'sh:node ex:R')} ex:R sh:path [sh:alternativePath ()]; sh:and (${terms(400, () => 'ex:M')}). ex:M sh:class ex:B.`,
    );
  });
});

describe('shapes above the bound of the read analysis', () => {
  const stores: InMemoryOneDb[] = [];
  afterEach(async () => {
    for (const store of stores.splice(0)) await store.close();
    vi.restoreAllMocks();
  });

  const iri = (value: string): TripleValueInput => ({ type: 'uri', value, rdfTermType: 'iri' });
  const t = (subject: string, predicate: string, object: string): TripleCreateInput => ({
    subject: iri(subject),
    predicate: iri(predicate),
    object: iri(object),
  });

  it('make every write validate in full, and the instance names why', async () => {
    const store = new InMemoryOneDb(true);
    stores.push(store);
    const validate = vi.spyOn(store.core, 'validate');
    const write = (triples: TripleCreateInput[]) =>
      runAsSystem(() =>
        store.service.createTripleBatch({
          mode: 'all-or-nothing',
          includeItems: false,
          items: triples.map((input) => ({ input })),
        }),
      );
    // A property shape whose path is a sequence of DEPTH alternatives.
    const node = (name: string, index: number) => `${EX}${name}${index}`;
    const list = (name: string, members: string[]) =>
      members.flatMap((member, index) => [
        t(node(name, index), RDF + 'first', member),
        t(
          node(name, index),
          RDF + 'rest',
          index + 1 < members.length ? node(name, index + 1) : RDF + 'nil',
        ),
      ]);
    const alternatives = Array.from({ length: DEPTH }, (_, index) => node('alternative', index));
    const shapeTriples = [
      t(EX + 'S', RDF_TYPE, SH + 'NodeShape'),
      t(EX + 'S', SH + 'targetClass', EX + 'A'),
      t(EX + 'S', SH + 'property', EX + 'P'),
      t(EX + 'P', SH + 'path', node('sequence', 0)),
      t(EX + 'P', SH + 'class', EX + 'B'),
      ...list('sequence', alternatives),
      ...alternatives.flatMap((alternative, index) => [
        t(alternative, SH + 'alternativePath', node(`members${index}-`, 0)),
        ...list(`members${index}-`, [EX + 'p', EX + 'q']),
      ]),
    ];
    await write(shapeTriples);
    expect(await store.core.storedShapes()).toEqual({
      validation: 'full',
      reason: bound(shapeTriples.length),
    });

    const before = validate.mock.calls.length;
    await write([t(EX + 'a', RDF_TYPE, EX + 'A')]);
    expect(validate.mock.calls.slice(before).map(([, options]) => options?.focus)).toEqual([
      undefined,
    ]);
  });
});
