import { Parser, type Term } from 'n3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runAsSystem } from '../../src/common/request-context';
import type { TripleCreateInput, TripleValueInput } from '../../src/domain/triples/triple-values';
import type { CoreTriple } from '../../src/validation/shacl/core-dataset';
import {
  analyzeShapes,
  READ_ANALYSIS_MAX_WORK,
  type ReadPattern,
} from '../../src/validation/shacl/core-read-patterns';
import { InMemoryOneDb } from '../onedb-triples/in-memory-onedb.helper';

// The read analysis of incremental validation runs on HD's main thread, outside the validation
// worker and its time limit. It collects each shape once per node that it applies at, and gives up
// above a bound on its work, after which every write validates in full (#77).

const EX = 'https://read-analysis.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDF_TYPE = RDF + 'type';
const PREFIXES = `@prefix sh: <${SH}>. @prefix rdf: <${RDF}>. @prefix ex: <${EX}>. `;
const BOUND = `the read analysis exceeds its bound of ${READ_ANALYSIS_MAX_WORK} units of work`;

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
    expect(analyzeInTime(shapes(turtle))).toEqual({
      incremental: false,
      reason: BOUND,
      patterns: [],
      shapeSubjects: expect.any(Set),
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
    expect(
      analyzeInTime(
        shapes(
          `ex:S sh:targetClass ex:A; sh:node ex:N0. ${levels(depth, (i) => `ex:N${i} sh:node ex:N${i + 1}.`)} ex:N${depth} sh:class ex:B.`,
        ),
      ),
    ).toMatchObject({ incremental: false, reason: BOUND });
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
    await write([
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
    ]);
    expect(await store.core.storedShapes()).toEqual({ validation: 'full', reason: BOUND });

    const before = validate.mock.calls.length;
    await write([t(EX + 'a', RDF_TYPE, EX + 'A')]);
    expect(validate.mock.calls.slice(before).map(([, options]) => options?.focus)).toEqual([
      undefined,
    ]);
  });
});
