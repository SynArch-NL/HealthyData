import { Parser } from 'n3';
import { describe, expect, it } from 'vitest';

import { type CoreTriple, shapeNodes } from '../../src/validation/shacl/core-dataset';
import { VALUE_KEY_MAX_LENGTH } from '../../src/validation/shacl/value-set';
import { keysOf, longest } from './map-keys.helper';

const EX = 'https://shape-nodes.test/';
const PREFIXES = `@prefix sh: <http://www.w3.org/ns/shacl#>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>. @prefix ex: <${EX}>.`;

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

/** The orders to try: as written, reversed, every rotation, and a few fixed shuffles. */
function orders(list: readonly CoreTriple[]): CoreTriple[][] {
  const result = [[...list], [...list].reverse()];
  for (let shift = 1; shift < list.length; shift++)
    result.push([...list.slice(shift), ...list.slice(0, shift)]);
  for (let seed = 1; seed <= 20; seed++) {
    let state = seed;
    const random = () => (state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const shuffled = [...list];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    result.push(shuffled);
  }
  return result;
}

const names = (nodes: Iterable<string>) => [...nodes].map((node) => node.slice(EX.length)).sort();

describe('shapeNodes', () => {
  it('finds the same nodes whatever the order of the triples', () => {
    const structure = triples(`
      ex:Patient rdfs:subClassOf ex:Person.
      ex:Patient a sh:NodeShape; sh:targetClass ex:Patient; sh:property ex:P; sh:or ex:or1; sh:node ex:N; sh:not ex:Not; sh:ignoredProperties ex:ig1.
      ex:P sh:path ex:alt; sh:qualifiedValueShape ex:Q.
      ex:alt sh:alternativePath ex:al1. ex:al1 rdf:first ex:a; rdf:rest ex:al2. ex:al2 rdf:first ex:seq; rdf:rest rdf:nil.
      ex:seq rdf:first ex:b; rdf:rest ex:seq2. ex:seq2 rdf:first ex:zom; rdf:rest rdf:nil. ex:zom sh:zeroOrMorePath ex:inv. ex:inv sh:inversePath ex:c.
      ex:or1 rdf:first ex:O1; rdf:rest rdf:nil.
      ex:ig1 rdf:first rdf:type; rdf:rest rdf:nil.
      ex:T sh:targetClass ex:Other; sh:in ex:shared. ex:U sh:targetClass ex:Other; sh:and ex:shared. ex:shared rdf:first ex:M; rdf:rest rdf:nil.
      ex:V sh:targetClass ex:Other; sh:in ex:in1. ex:in1 rdf:first "x"; rdf:rest rdf:nil; sh:node ex:N2.
    `);
    const expected = [
      'O1',
      'M',
      'N',
      'N2',
      'Not',
      'P',
      'Patient',
      'Q',
      'T',
      'U',
      'V',
      'al1',
      'al2',
      'alt',
      'ig1',
      'in1',
      'inv',
      'or1',
      'seq',
      'seq2',
      'shared',
      'zom',
    ].sort();

    for (const order of orders(structure)) expect(names(shapeNodes(order))).toEqual(expected);
  });

  it('takes what the validation worker takes as shapes or refuses, and nothing else', () => {
    const structure = triples(`
      ex:report a sh:ValidationReport; sh:conforms true; sh:result ex:r1. ex:r1 sh:focusNode ex:x; sh:resultSeverity sh:Violation.
      ex:onto sh:declare ex:d. ex:d sh:prefix "ex".
      ex:g sh:shapesGraph ex:graph.
      ex:typedLiterally rdf:type "http://www.w3.org/ns/shacl#NodeShape".
      ex:data rdf:first ex:x; rdf:rest rdf:nil.
      ex:S a sh:PropertyShape; sh:path ex:p.
      ex:Sparql sh:sparql ex:constraint.
      ex:imports <http://www.w3.org/2002/07/owl#imports> ex:other. ex:component a sh:ConstraintComponent.
    `);
    // Turtle has no literal subjects; the API stores one.
    structure.push({
      id: 'literal',
      subject: { type: 'literal', value: `${EX}literal` },
      predicate: { type: 'iri', value: 'http://www.w3.org/ns/shacl#targetClass' },
      object: { type: 'iri', value: `${EX}A` },
    });
    // An unsupported extension, an import and a refused class: the worker refuses them, and they are not left out here.
    expect(names(shapeNodes(structure))).toEqual(['S', 'Sparql', 'component', 'imports']);
  });

  it('walks a deep path without exhausting the stack', () => {
    const depth = 10_000;
    const lines = [`ex:S sh:targetClass ex:A; sh:property ex:P. ex:P sh:path ex:n0.`];
    for (let level = 0; level < depth; level++)
      lines.push(
        `ex:n${level} rdf:first ex:n${level + 1}; rdf:rest ex:r${level}. ex:r${level} rdf:first ex:p; rdf:rest rdf:nil.`,
      );
    lines.push(`ex:n${depth} sh:inversePath ex:p.`);
    const nodes = shapeNodes(triples(lines.join('\n')));
    expect(nodes.has(`${EX}n${depth}`)).toBe(true);
    expect(nodes.size).toBe(2 + 2 * depth + 1);
  });

  // Its maps and sets are keyed by numbers, or by a value of at most VALUE_KEY_MAX_LENGTH characters
  // or the digest of a longer one (value-set.ts), so that a lookup does not depend on the length of
  // the other values.
  it('keys its maps and sets by numbers and short keys', () => {
    const long = (name: string, index: number) =>
      `${name}${'x'.repeat(20_000 - name.length - 1)}${index}`;
    const classes = [0, 1, 2].map((index) => long('class', index));
    const nodes = [0, 1, 2].map((index) => long('node', index));
    const paths = [0, 1].map((index) => long('path', index));
    const list = nodes
      .map(
        (node, index) =>
          `ex:${node} rdf:first ex:M; rdf:rest ${nodes[index + 1] ? `ex:${nodes[index + 1]}` : 'rdf:nil'}.`,
      )
      .join(' ');
    const { keys, result } = keysOf(() =>
      shapeNodes(
        triples(
          `${classes.map((name) => `ex:${name} rdfs:subClassOf ex:B.`).join(' ')} ex:S sh:and ex:${nodes[0]}; sh:property ex:P. ex:P sh:path ex:${paths[0]}. ex:${paths[0]} sh:inversePath ex:${paths[1]}. ${list} ex:M sh:class ex:B.`,
        ),
      ),
    );
    expect(names(result)).toEqual([...classes, ...nodes, paths[0], 'M', 'P', 'S'].sort());
    expect(longest(keys)).toBeLessThanOrEqual(VALUE_KEY_MAX_LENGTH);
  });
});
