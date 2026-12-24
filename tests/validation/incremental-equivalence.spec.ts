import { afterAll, describe, expect, it, vi } from 'vitest';
import { Parser, type Term } from 'n3';

import type { DatabaseService, QueryExecutor } from '../../src/infrastructure/db/database.service';
import {
  type CoreDatasetRepository,
  type CoreTriple,
  SHAPE_FINGERPRINT_TERMS,
} from '../../src/validation/shacl/core-dataset';
import {
  affectedFocusNodes,
  termKey,
  type DatasetChange,
  type GraphReader,
  ReadBudget,
} from '../../src/validation/shacl/core-incremental';
import { analyzeShapes, isShapeChange } from '../../src/validation/shacl/core-read-patterns';
import {
  SHACL_CORE_CONSTRUCTS,
  SHACL_CORE_PARAMETERS,
  type ShaclCoreParameter,
} from '../../src/validation/shacl/shacl-constructs';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { ValidationFailedException } from '../../src/validation/shacl/validation.exception';
import type { ShapeValidationResult } from '../../src/validation/shacl/validation.types';
import { testConfig } from '../test-config.helper';

/** Reads that nothing ends. */
const UNBOUNDED = new ReadBudget(Infinity);

const prefixes =
  '@prefix ex: <https://incremental.test/>. @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>. ';
const EX = 'https://incremental.test/';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const SH = 'http://www.w3.org/ns/shacl#';

/** Shapes as Turtle; blank nodes become IRIs, as HealthyData stores them. */
function parse(turtle: string, firstId: number): CoreTriple[] {
  const term = (value: Term) =>
    value.termType === 'Literal'
      ? {
          type: 'literal' as const,
          value: value.value,
          datatype: value.datatype.value,
          ...(value.language ? { language: value.language } : {}),
        }
      : {
          type: 'iri' as const,
          value: value.termType === 'BlankNode' ? 'urn:skolem:' + value.value : value.value,
        };
  return new Parser().parse(prefixes + turtle).map((q, index) => ({
    id: String(firstId + index),
    subject: term(q.subject),
    predicate: term(q.predicate),
    object: term(q.object),
  }));
}

/** Shape templates that together cover the SHACL Core constructs that incremental validation analyses. */
const SHAPES = [
  'ex:S1 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; sh:class ex:B; sh:maxCount 2].',
  'ex:S2 a sh:NodeShape; sh:targetSubjectsOf ex:q; sh:property [sh:path ex:q; sh:datatype xsd:integer; sh:maxCount 1].',
  'ex:S3 a sh:NodeShape; sh:targetObjectsOf ex:p; sh:class ex:B.',
  'ex:S4 a sh:NodeShape; sh:targetClass ex:B; sh:property [sh:path [sh:inversePath ex:r]; sh:maxCount 1].',
  'ex:S5 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path (ex:p ex:r); sh:class ex:C].',
  'ex:S6 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:r; sh:node ex:N6]. ex:N6 a sh:NodeShape; sh:property [sh:path ex:q; sh:minCount 1].',
  'ex:S7 a sh:NodeShape; sh:targetClass ex:C; sh:or ([sh:property [sh:path ex:r; sh:minCount 1]] [sh:property [sh:path ex:q; sh:minCount 1]]).',
  'ex:S8 a sh:NodeShape; sh:targetClass ex:B; sh:closed true; sh:ignoredProperties (rdf:type); sh:property [sh:path ex:p]; sh:property [sh:path ex:q]; sh:property [sh:path ex:s].',
  'ex:S9 a sh:NodeShape; sh:targetSubjectsOf ex:s; sh:property [sh:path ex:s; sh:disjoint ex:q].',
  'ex:S10 a sh:NodeShape; sh:targetClass ex:C; sh:property [sh:path [sh:alternativePath (ex:p ex:r)]; sh:class ex:A].',
  'ex:S11 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:C]; sh:qualifiedMinCount 1].',
  'ex:S12 a sh:NodeShape; sh:targetClass ex:B; sh:not [sh:property [sh:path ex:r; sh:class ex:A]].',
  'ex:S13 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path (ex:r [sh:zeroOrOnePath ex:p]); sh:in (ex:n0 ex:n1 ex:n2 ex:n3)].',
  // Nested shapes on value nodes, which read past the focus node.
  'ex:S14 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; sh:not [sh:class ex:C]].',
  'ex:S15 a sh:NodeShape; sh:targetClass ex:C; sh:property [sh:path ex:r; sh:or ([sh:class ex:A] [sh:class ex:B])].',
  'ex:S16 a sh:NodeShape; sh:targetClass ex:B; sh:property [sh:path ex:p; sh:property [sh:path ex:q; sh:minCount 1]].',
  // A subclass: instances of ex:D are instances of ex:B for sh:class and sh:targetClass.
  'ex:D rdfs:subClassOf ex:B. ex:S17 a sh:NodeShape; sh:targetClass ex:C; sh:property [sh:path ex:p; sh:class ex:B; sh:maxCount 1].',
  // Language-tagged literals.
  'ex:S18 a sh:NodeShape; sh:targetSubjectsOf ex:s; sh:property [sh:path ex:s; sh:languageIn ("nl" "en"); sh:uniqueLang true].',
  // More nested shapes on value nodes: sh:closed and the pair constraints, also mixed with sh:class and
  // under an inverse path, a nested property shape in sh:qualifiedValueShape, a datatype or a class,
  // and a nested shape with targets of its own.
  'ex:S19 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:r; sh:node [sh:closed true; sh:ignoredProperties (rdf:type); sh:property [sh:path ex:q]; sh:property [sh:path ex:s]]].',
  'ex:S20 a sh:NodeShape; sh:targetClass ex:C; sh:property [sh:path ex:p; sh:node [sh:property [sh:path ex:r; sh:disjoint ex:p]]].',
  'ex:S21 a sh:NodeShape; sh:targetClass ex:B; sh:property [sh:path ex:r; sh:xone ([sh:class ex:A] [sh:disjoint ex:p])].',
  'ex:S22 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:property [sh:path ex:s; sh:minCount 1]]; sh:qualifiedMaxCount 1].',
  'ex:S23 a sh:NodeShape; sh:targetClass ex:D; sh:property [sh:path ex:q; sh:or ([sh:datatype xsd:integer] [sh:class ex:A])].',
  'ex:S24 a sh:NodeShape; sh:targetClass ex:C; sh:property [sh:path ex:s; sh:node ex:N24]. ex:N24 a sh:NodeShape; sh:targetSubjectsOf ex:p; sh:class ex:B.',
  'ex:S25 a sh:NodeShape; sh:targetClass ex:B; sh:property [sh:path ex:q; sh:node [sh:property [sh:path ex:p; sh:equals ex:r]]].',
  'ex:S26 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path [sh:inversePath ex:p]; sh:not [sh:closed true; sh:ignoredProperties (rdf:type ex:p)]].',
  'ex:S27 a sh:NodeShape; sh:targetClass ex:B; sh:property [sh:path ex:p; sh:and ([sh:property [sh:path ex:q; sh:lessThanOrEquals ex:q]] [sh:class ex:C])].',
  'ex:S28 a sh:NodeShape; sh:targetClass ex:D; sh:property [sh:path ex:r; sh:node [sh:property [sh:path ex:q; sh:lessThan ex:s]]].',
  // A qualified value shape below a value node, which shacl-engine applies to the qualified values.
  'ex:S29 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1]]].',
  'ex:S30 a sh:NodeShape; sh:targetClass ex:C; sh:property [sh:path ex:s; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:property [sh:path ex:q; sh:minCount 1]]; sh:qualifiedMaxCount 1]]].',
  // Literals as nodes (#124): a path through a literal value back to the other nodes that have it, object
  // targets that are literals, and a literal target node that spells the IRI of a node.
  'ex:S31 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path (ex:q [sh:inversePath ex:q]); sh:maxCount 1].',
  'ex:S32 a sh:NodeShape; sh:targetObjectsOf ex:r; sh:nodeKind sh:IRI.',
  'ex:S33 a sh:NodeShape; sh:targetObjectsOf ex:q; sh:maxInclusive 1.',
  'ex:S34 a sh:NodeShape; sh:targetNode "https://incremental.test/n1"; sh:property [sh:path [sh:inversePath ex:p]; sh:maxCount 1].',
  // Target nodes that a change can leave without a triple (#74): one that needs none, one that needs one.
  'ex:S35 a sh:NodeShape; sh:targetNode ex:n1; sh:property [sh:path ex:s; sh:maxCount 1].',
  'ex:S36 a sh:NodeShape; sh:targetNode ex:n2; sh:property [sh:path ex:r; sh:minCount 1].',
];
const NODES = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5'].map((name) => EX + name);
const CLASSES = ['A', 'B', 'C', 'D'].map((name) => EX + name);
const PREDICATES = ['p', 'r', 'q', 's'].map((name) => EX + name);

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Reads like `CoreDatasetRepository.reader`: nodes by term, predicates as IRIs. */
function memoryReader(triples: readonly CoreTriple[]): GraphReader {
  return {
    async triplesOfSubjects(nodes) {
      const wanted = new Set(nodes.map(termKey));
      return triples.filter((t) => wanted.has(termKey(t.subject)));
    },
    async triplesWithObjects(predicates, nodes) {
      const p = new Set(predicates);
      const o = new Set(nodes.map(termKey));
      return triples.filter(
        (t) => t.predicate.type === 'iri' && p.has(t.predicate.value) && o.has(termKey(t.object)),
      );
    },
  };
}

/**
 * The dataset repository that `CoreValidationService` uses, over triples in memory: the whole dataset,
 * its size, a reader by term, and the shape fingerprint, computed as
 * `CoreDatasetRepository.shapeFingerprint` computes it: the count and the highest ID of the triples with
 * one of `SHAPE_FINGERPRINT_TERMS` as predicate or object.
 */
class MemoryDataset {
  triples: CoreTriple[] = [];
  async read(): Promise<CoreTriple[]> {
    return [...this.triples];
  }
  async count(): Promise<number> {
    return this.triples.length;
  }
  async readByIds(_executor: unknown, ids: readonly string[]): Promise<CoreTriple[]> {
    const wanted = new Set(ids);
    return this.triples.filter((t) => wanted.has(t.id));
  }
  reader(): GraphReader {
    return memoryReader(this.triples);
  }
  async shapeFingerprint(): Promise<string> {
    const shapeTerm = (term: CoreTriple['object']) =>
      term.type === 'iri' && SHAPE_FINGERPRINT_TERMS.includes(term.value);
    const shaped = this.triples.filter((t) => shapeTerm(t.predicate) || shapeTerm(t.object));
    return `${shaped.length}:${shaped.reduce((max, t) => Math.max(max, Number(t.id)), 0)}`;
  }
}

const errorKeys = (result: ShapeValidationResult) =>
  result.errors
    .map((e) => [e.focusNode, e.sourceShape, e.constraintComponent, e.path ?? ''].join(' | '))
    .sort();

/** A triple about `ex:` nodes; `o` is a node, or a string literal when `literal`. */
const fact = (id: string, s: string, p: string, o: string, literal = false): CoreTriple => ({
  id,
  subject: { type: 'iri', value: EX + s },
  predicate: { type: 'iri', value: p.startsWith('http') ? p : EX + p },
  object: literal
    ? { type: 'literal', value: o, datatype: XSD + 'string' }
    : { type: 'iri', value: EX + o },
});

/**
 * A change of a valid dataset that touches what one SHACL Core parameter reads: the shapes with the
 * parameter, the stored data, the triples it deletes (by `ex:` subject and predicate, `a` for
 * `rdf:type`), the triples it inserts, and whether the dataset after it is valid.
 */
interface ConstructSample {
  readonly shapes: string;
  readonly data: string;
  readonly deletes?: readonly [subject: string, predicate: string];
  readonly insert?: string;
  readonly valid: boolean;
}

describe('incremental validation is equivalent to full validation', () => {
  const config = (incremental: boolean) =>
    testConfig({
      SHACL_INCREMENTAL_VALIDATION: String(incremental),
    });
  // Validates triples directly, to build valid datasets and for the read-pattern tests.
  const service = new CoreValidationService(
    {} as CoreDatasetRepository,
    {} as DatabaseService,
    config(false),
  );
  // Two services over one dataset in memory, which decide between full and incremental validation as
  // in production (`validateChange`): one with incremental validation off, one with it on.
  const memory = new MemoryDataset();
  const executor = {} as QueryExecutor;
  const database = {
    exclusiveTransaction: async (
      _lock: string,
      work: (executor: QueryExecutor) => Promise<unknown>,
    ) => work(executor),
  } as unknown as DatabaseService;
  const full = new CoreValidationService(
    memory as unknown as CoreDatasetRepository,
    database,
    config(false),
  );
  const incremental = new CoreValidationService(
    memory as unknown as CoreDatasetRepository,
    database,
    config(true),
  );
  afterAll(async () => {
    for (const each of [service, full, incremental]) await each.onModuleDestroy();
  });

  /** The result of a write, also when it fails validation. */
  const outcome = async (
    write: () => Promise<ShapeValidationResult>,
  ): Promise<ShapeValidationResult> => {
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof ValidationFailedException)) throw error;
      const response = error.getResponse() as Pick<
        ShapeValidationResult,
        'errors' | 'appliedShapeIds'
      >;
      return { valid: false, errors: response.errors, appliedShapeIds: response.appliedShapeIds };
    }
  };

  /**
   * Validates a change of a stored dataset through `CoreValidationService`. The incremental service
   * first audits `before`, which makes it learn the shapes as an instance does, then validates the
   * change as planned (a dry run) and as written; the other service validates the written change in
   * full. Returns the audit and the three results.
   */
  async function throughService(before: CoreTriple[], change: DatasetChange) {
    const removed = new Set(change.deleted.map((t) => t.id));
    const after = [...before.filter((t) => !removed.has(t.id)), ...change.inserted];
    memory.triples = before;
    const audited = await incremental.audit();
    const planned = await incremental.validatePlanned(executor, change);
    memory.triples = after;
    // Every inserted triple is new: its ID is above `since`.
    const write = {
      deleted: change.deleted,
      insertedIds: change.inserted.map((t) => t.id),
      since: '0',
    };
    const written = await outcome(() => incremental.assertWritten(executor, write));
    const inFull = await outcome(() => full.assertWritten(executor, write));
    return { audited, full: inFull, written, planned };
  }

  /**
   * Validates a change of a valid dataset in full and incrementally (written and planned) through
   * `CoreValidationService`, expects the same errors, and returns the full result. The change must not
   * touch the shapes, so that the incremental service does validate incrementally. `deletes` picks the
   * deleted triples from the data.
   */
  const expectSameErrors = async (
    shapesTurtle: string,
    dataTurtle: string,
    deletes: (t: CoreTriple) => boolean,
    insertTurtle = '',
  ) => {
    const shapes = parse(shapesTurtle, 1);
    const data = parse(dataTurtle, 1000);
    const model = analyzeShapes(shapes);
    const change: DatasetChange = {
      deleted: data.filter(deletes),
      inserted: insertTurtle ? parse(insertTurtle, 2000) : [],
    };
    expect(model.incremental).toBe(true);
    expect([...change.deleted, ...change.inserted].some((t) => isShapeChange(t, model))).toBe(
      false,
    );
    const result = await throughService([...shapes, ...data], change);
    expect(result.audited.valid).toBe(true);
    expect(errorKeys(result.written)).toEqual(errorKeys(result.full));
    expect(errorKeys(result.planned)).toEqual(errorKeys(result.full));
    return result.full;
  };
  /** Matches a triple by its `ex:` subject and predicate (`a` for `rdf:type`). */
  const about = (s: string, p: string) => (t: CoreTriple) =>
    t.subject.value === EX + s && t.predicate.value === (p === 'a' ? RDF_TYPE : EX + p);

  it('gives the same errors for random shapes, valid datasets, and changes', async () => {
    let compared = 0;
    let invalidChanges = 0;
    // Counts the incremental validations of a subgraph: the cases must take that path, not fall back.
    const validate = vi.spyOn(incremental, 'validate');
    for (let seed = 1; seed <= 6000; seed++) {
      const next = random(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      // Few shapes per case, so that the reads of one shape do not hide a gap in another's.
      const chosen = new Set(
        Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(SHAPES)),
      );
      const shapes = parse([...chosen].join(' '), 1);
      let id = 1000;
      const triple = (): CoreTriple => {
        const predicate = next() < 0.3 ? RDF_TYPE : pick(PREDICATES);
        // Literals also on the predicates that shapes target or follow, spelled like a node or a
        // class: the term kind, not the spelling, decides what they are (#124).
        const object =
          predicate === RDF_TYPE
            ? { type: next() < 0.1 ? ('literal' as const) : ('iri' as const), value: pick(CLASSES) }
            : predicate === EX + 'q' && next() < 0.6
              ? {
                  type: 'literal' as const,
                  value: String(Math.floor(next() * 3)),
                  datatype: XSD + (next() < 0.8 ? 'integer' : 'string'),
                }
              : predicate === EX + 's' && next() < 0.5
                ? {
                    type: 'literal' as const,
                    value: pick(['a', 'b']),
                    datatype: RDF_LANG_STRING,
                    language: pick(['nl', 'en', 'fr']),
                  }
                : (predicate === EX + 'p' || predicate === EX + 'r') && next() < 0.25
                  ? { type: 'literal' as const, value: pick(NODES), datatype: XSD + 'string' }
                  : { type: 'iri' as const, value: pick(NODES) };
        return {
          id: String(id++),
          subject: { type: 'iri', value: pick(NODES) },
          predicate: { type: 'iri', value: predicate },
          object,
        };
      };
      // A valid dataset: random data, from which the triples of violating focus nodes are removed.
      let data = Array.from({ length: 6 + Math.floor(next() * 14) }, triple);
      for (let round = 0; round < 10; round++) {
        const result = await service.validate([...shapes, ...data]);
        if (result.valid) break;
        // A failing literal is only an object; a failing IRI loses its own triples and some that refer to it.
        const failing = new Set(result.errors.map((e) => e.focusNode));
        data = data.filter(
          (t) =>
            !failing.has(t.subject.value) &&
            !(failing.has(t.object.value) && (t.object.type === 'literal' || next() < 0.5)),
        );
      }
      const before = [...shapes, ...data];
      const deleted = data.filter(() => next() < 0.2);
      // Half of the new triples are about a node that others refer to, which tests the reads past the focus node.
      const referred = data.flatMap((t) =>
        t.object.type === 'iri' && NODES.includes(t.object.value) ? [t.object.value] : [],
      );
      const inserted = Array.from({ length: Math.floor(next() * 4) }, () => {
        const added = triple();
        return referred.length > 0 && next() < 0.5
          ? { ...added, subject: { type: 'iri' as const, value: pick(referred) } }
          : added;
      });
      const change: DatasetChange = { deleted, inserted };

      const result = await throughService(before, change);
      if (!result.audited.valid) continue;
      for (const each of [result.written, result.planned]) {
        expect({ seed, valid: each.valid, errors: errorKeys(each) }).toEqual({
          seed,
          valid: result.full.valid,
          errors: errorKeys(result.full),
        });
      }
      compared++;
      if (!result.full.valid) invalidChanges++;
    }
    // The cases must exercise both outcomes, and take the incremental path: of the two incremental
    // validations per case (dry run and written), at least three in four validate a subgraph, which one
    // that falls back to a full validation or finds no affected node does not.
    const subgraphs = validate.mock.calls.filter((call) => call[1]?.focus !== undefined).length;
    validate.mockRestore();
    expect(compared).toBeGreaterThan(4000);
    expect(invalidChanges).toBeGreaterThan(500);
    expect(subgraphs).toBeGreaterThan(1.5 * compared);
  }, 300_000);

  it('falls back for shapes whose reads are unbounded', () => {
    const model = analyzeShapes(
      parse(
        'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path [sh:zeroOrMorePath ex:p]; sh:class ex:B].',
        1,
      ),
    );
    expect(model).toMatchObject({ incremental: false, reason: 'a path of unbounded length' });
  });

  // The service validates in full what the analysis cannot bound: the shapes give no read patterns, so
  // an incremental validation would find no focus node and answer valid without validating.
  it('validates a change in full when the shapes read without bound', async () => {
    const shapes = parse(
      'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path [sh:oneOrMorePath ex:p]; sh:class ex:B].',
      1,
    );
    const result = await throughService([...shapes, ...parse('ex:a a ex:A.', 1000)], {
      deleted: [],
      inserted: parse('ex:a ex:p ex:x.', 2000),
    });
    expect(result.audited.valid).toBe(true);
    expect(result.full.valid).toBe(false);
    expect(errorKeys(result.written)).toEqual(errorKeys(result.full));
    expect(errorKeys(result.planned)).toEqual(errorKeys(result.full));
  });

  // Repetition paths through a diamond and a cycle (#194): the change is several edges from the focus
  // node, which reaches it by more than one route, and the service validates it in full.
  it('validates a change in full for repetition paths through a diamond and a cycle', async () => {
    const shapes = parse(
      'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path [sh:zeroOrMorePath ex:p]; sh:class ex:B], [sh:path (ex:r [sh:oneOrMorePath ex:p]); sh:class ex:B].',
      1,
    );
    // From ex:a a diamond through ex:b and ex:c to ex:d, then the cycle ex:d, ex:e, ex:d.
    const data = parse(
      'ex:a a ex:A, ex:B; ex:p ex:b, ex:c; ex:r ex:c. ex:b a ex:B; ex:p ex:d. ex:c a ex:B; ex:p ex:d. ex:d a ex:B; ex:p ex:e. ex:e a ex:B; ex:p ex:d.',
      1000,
    );
    const validate = vi.spyOn(incremental, 'validate');
    const result = await throughService([...shapes, ...data], {
      deleted: data.filter(about('e', 'a')),
      inserted: [],
    });
    const subgraphs = validate.mock.calls.filter((call) => call[1]?.focus !== undefined).length;
    validate.mockRestore();
    expect(result.audited.valid).toBe(true);
    expect(result.full.errors.map((error) => [error.focusNode, error.path])).toEqual([
      [EX + 'a', `<${EX}p>*`],
      [EX + 'a', `<${EX}r>/<${EX}p>+`],
    ]);
    expect(errorKeys(result.written)).toEqual(errorKeys(result.full));
    expect(errorKeys(result.planned)).toEqual(errorKeys(result.full));
    expect(subgraphs).toBe(0);
  });

  // A target node stays a target when a change deletes the last triple that its validation reads. The
  // engine skips every shape on an empty data graph, so nothing was validated then (#74).
  it.each([
    ['sh:minCount', 'sh:property [sh:path ex:p; sh:minCount 1]', 'MinCountConstraintComponent'],
    ['sh:hasValue', 'sh:property [sh:path ex:p; sh:hasValue ex:x]', 'HasValueConstraintComponent'],
    ['sh:class', 'sh:class ex:C', 'ClassConstraintComponent'],
    [
      'an inverse path',
      'sh:property [sh:path [sh:inversePath ex:q]; sh:minCount 1]',
      'MinCountConstraintComponent',
    ],
    [
      'a nested shape',
      'sh:node [sh:property [sh:path ex:p; sh:minCount 1]]',
      'NodeConstraintComponent',
    ],
    [
      'a qualified count',
      'sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:nodeKind sh:IRI]; sh:qualifiedMinCount 1]',
      'QualifiedMinCountConstraintComponent',
    ],
    ['sh:maxCount', 'sh:property [sh:path ex:p; sh:maxCount 1]', undefined],
    ['sh:not', 'sh:not [sh:property [sh:path ex:r; sh:minCount 1]]', undefined],
  ])(
    'agrees when a target node loses its last triple, for %s',
    async (_name, constraint, component) => {
      const result = await expectSameErrors(
        `ex:S a sh:NodeShape; sh:targetNode ex:t; ${constraint}.`,
        'ex:t ex:p ex:x. ex:t a ex:C. ex:u ex:q ex:t.',
        () => true,
      );
      expect(result.errors.map((error) => error.constraintComponent)).toEqual(
        component ? [SH + component] : [],
      );
    },
  );

  it('agrees when a literal target node loses the last triple that points at it', async () => {
    const result = await expectSameErrors(
      'ex:S a sh:NodeShape; sh:targetNode "t"; sh:property [sh:path [sh:inversePath ex:p]; sh:minCount 1].',
      'ex:u ex:p "t".',
      () => true,
    );
    expect(result.errors).toHaveLength(1);
  });

  // A dry run that falls back to a full validation validates the stored dataset without the triples it
  // deletes, as its commit will.
  it('validates a dry run with a deletion in full when the shapes read without bound', async () => {
    const shapes = parse(
      'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path [sh:oneOrMorePath ex:p]; sh:minCount 1].',
      1,
    );
    const data = parse('ex:a a ex:A; ex:p ex:x.', 1000);
    const result = await throughService([...shapes, ...data], {
      deleted: data.filter(about('a', 'p')),
      inserted: [],
    });
    expect(result.audited.valid).toBe(true);
    expect(result.full.valid).toBe(false);
    expect(errorKeys(result.planned)).toEqual(errorKeys(result.full));
    expect(errorKeys(result.written)).toEqual(errorKeys(result.full));
  });

  // A dry run does not change the stored shapes, so their fingerprint does not show a planned subclass;
  // only recognizing `rdfs:subClassOf` as a shape change sends it to a full validation.
  it('validates a planned rdfs:subClassOf in full', async () => {
    const shapes = parse(
      'ex:S a sh:NodeShape; sh:targetClass ex:B; sh:property [sh:path ex:name; sh:minCount 1].',
      1,
    );
    const result = await throughService([...shapes, ...parse('ex:x a ex:D.', 1000)], {
      deleted: [],
      inserted: parse('ex:D rdfs:subClassOf ex:B.', 2000),
    });
    expect(result.audited.valid).toBe(true);
    expect(result.full.errors.map((error) => error.focusNode)).toEqual([EX + 'x']);
    expect(errorKeys(result.planned)).toEqual(errorKeys(result.full));
    expect(errorKeys(result.written)).toEqual(errorKeys(result.full));
  });

  // Each step of a sequence path is read where the steps before it lead, not only the first.
  it.each([
    [
      'the second step',
      'ex:a a ex:A; ex:p ex:v. ex:v ex:r ex:w. ex:w ex:q ex:z.',
      about('v', 'r'),
      '',
      false,
    ],
    [
      'the third step',
      'ex:a a ex:A; ex:p ex:v. ex:v ex:r ex:w. ex:w ex:q ex:z.',
      about('w', 'q'),
      '',
      false,
    ],
    [
      'a new last step',
      'ex:a a ex:A; ex:p ex:v. ex:v ex:r ex:w. ex:w ex:q ex:z.',
      about('w', 'q'),
      'ex:w ex:q ex:y.',
      true,
    ],
  ] as const)(
    'agrees for a sequence path when %s changes',
    async (_step, data, deletes, insert, valid) => {
      const shapes =
        'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path (ex:p ex:r ex:q); sh:minCount 1].';
      expect((await expectSameErrors(shapes, data, deletes, insert)).valid).toBe(valid);
    },
  );

  // The empty branch of a nested sh:zeroOrOnePath: the value nodes of the steps before it are values too.
  it.each([
    [
      'a value node before the optional step',
      'ex:a a ex:A; ex:r ex:v. ex:v a ex:C.',
      about('v', 'a'),
      false,
    ],
    [
      'a value node after the optional step',
      'ex:a a ex:A; ex:r ex:v. ex:v a ex:C; ex:p ex:w. ex:w a ex:C.',
      about('w', 'a'),
      false,
    ],
  ] as const)(
    'agrees for a nested sh:zeroOrOnePath when the class of %s changes',
    async (_node, data, deletes, valid) => {
      const shapes =
        'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path (ex:r [sh:zeroOrOnePath ex:p]); sh:class ex:C].';
      expect((await expectSameErrors(shapes, data, deletes)).valid).toBe(valid);
    },
  );

  it('recognizes the changes that touch the shapes', () => {
    const model = analyzeShapes(
      parse(
        'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P. ex:P sh:path ex:p; sh:in ex:l1. ex:l1 rdf:first ex:x; rdf:rest rdf:nil.',
        1,
      ),
    );
    const one = (turtle: string) => parse(turtle, 1000)[0]!;
    for (const turtle of [
      'ex:x sh:minCount 1.',
      'ex:x a sh:NodeShape.',
      'ex:x rdf:first ex:y.',
      'ex:x rdf:rest rdf:nil.',
      'ex:D rdfs:subClassOf ex:B.',
      'ex:x <http://www.w3.org/2002/07/owl#imports> ex:y.',
      'ex:P ex:label "x".',
      'ex:l1 ex:label "x".',
      'ex:x ex:P ex:y.',
    ]) {
      expect(isShapeChange(one(turtle), model), turtle).toBe(true);
    }
    for (const turtle of [
      'ex:x a ex:A.',
      'ex:x ex:p ex:y.',
      'ex:x ex:p "http://www.w3.org/ns/shacl#NodeShape".',
      'ex:x a "http://www.w3.org/ns/shacl#NodeShape".',
    ]) {
      expect(isShapeChange(one(turtle), model), turtle).toBe(false);
    }
  });

  it('reads only the rdf:type of a node that sh:class checks, so other changes there do not spread', async () => {
    const shapes = parse(
      'ex:S a sh:NodeShape; sh:targetSubjectsOf ex:inModel; sh:property [sh:path ex:inModel; sh:class ex:Model].',
      1,
    );
    const model = analyzeShapes(shapes);
    const data = [
      fact('1', 'model', RDF_TYPE, 'Model'),
      fact('2', 'e1', 'inModel', 'model'),
      fact('3', 'e2', 'inModel', 'model'),
      fact('4', 'model', 'name', 'old', true),
    ];
    const reader = memoryReader([...shapes, ...data]);
    const rename = await affectedFocusNodes(
      model,
      { deleted: [data[3]!], inserted: [fact('5', 'model', 'name', 'new', true)] },
      reader,
      UNBOUNDED,
    );
    expect(rename.map((node) => node.value)).toEqual([EX + 'model']);
    const retype = await affectedFocusNodes(
      model,
      { deleted: [data[0]!], inserted: [] },
      reader,
      UNBOUNDED,
    );
    expect(retype.map((node) => node.value).sort()).toEqual(
      [EX + 'e1', EX + 'e2', EX + 'model'].sort(),
    );
  });

  // A nested shape on the value nodes reads only what its own constraints read there (#72).
  it.each([
    ['sh:or', 'sh:or ([sh:class ex:Person] [sh:class ex:User])'],
    ['sh:and', 'sh:and ([sh:class ex:User])'],
    ['sh:xone', 'sh:xone ([sh:class ex:Person] [sh:class ex:User])'],
    ['sh:not', 'sh:not [sh:class ex:Person]'],
    ['sh:node', 'sh:node [sh:class ex:User]'],
    ['sh:qualifiedValueShape', 'sh:qualifiedValueShape [sh:class ex:User]; sh:qualifiedMinCount 1'],
  ])(
    'reads only the rdf:type of a node that a nested sh:class checks (%s)',
    async (_construct, constraint) => {
      const shapes = parse(
        `ex:S a sh:NodeShape; sh:targetSubjectsOf ex:attributedTo; sh:property [sh:path ex:attributedTo; ${constraint}].`,
        1,
      );
      const model = analyzeShapes(shapes);
      expect(model.incremental).toBe(true);
      const data = [
        fact('1', 'user', RDF_TYPE, 'User'),
        fact('2', 'r1', 'attributedTo', 'user'),
        fact('3', 'r2', 'attributedTo', 'user'),
        fact('4', 'user', 'name', 'old', true),
      ];
      const reader = memoryReader([...shapes, ...data]);
      const rename = await affectedFocusNodes(
        model,
        { deleted: [data[3]!], inserted: [fact('5', 'user', 'name', 'new', true)] },
        reader,
        UNBOUNDED,
      );
      expect(rename.map((node) => node.value)).toEqual([EX + 'user']);
      const retype = await affectedFocusNodes(
        model,
        { deleted: [data[0]!], inserted: [fact('6', 'user', RDF_TYPE, 'Person')] },
        reader,
        UNBOUNDED,
      );
      expect(retype.map((node) => node.value).sort()).toEqual(
        [EX + 'r1', EX + 'r2', EX + 'user'].sort(),
      );
    },
  );

  it.each([
    ['sh:closed', 'sh:node [sh:closed true; sh:ignoredProperties (rdf:type)]'],
    ...['equals', 'disjoint', 'lessThan', 'lessThanOrEquals'].map((pair) => [
      `sh:${pair}`,
      `sh:node [sh:property [sh:path ex:knows; sh:${pair} ex:blocks]]`,
    ]),
  ])('still reads all triples of a nested node that %s checks', async (_constraint, nested) => {
    const shapes = parse(
      `ex:S a sh:NodeShape; sh:targetSubjectsOf ex:attributedTo; sh:property [sh:path ex:attributedTo; ${nested}].`,
      1,
    );
    const model = analyzeShapes(shapes);
    const data = [fact('1', 'user', RDF_TYPE, 'User'), fact('2', 'r1', 'attributedTo', 'user')];
    const change = await affectedFocusNodes(
      model,
      { deleted: [], inserted: [fact('3', 'user', 'blocks', 'r1')] },
      memoryReader([...shapes, ...data]),
      UNBOUNDED,
    );
    expect(change.map((node) => node.value).sort()).toEqual([EX + 'r1', EX + 'user'].sort());
  });

  // shacl-engine 1.1.3 applies a qualified value shape below a value node to the qualified values
  // themselves (1.1.2 applied it to the value node of the enclosing context); the reads must reach them.
  const owner = 'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ';
  it.each([
    [
      'a class',
      owner +
        '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1]]].',
      'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w. ex:w a ex:B.',
      about('w', 'a'),
      '',
      false,
    ],
    [
      'a path',
      owner +
        '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:property [sh:path ex:s; sh:minCount 1]]; sh:qualifiedMinCount 1]]].',
      'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w. ex:w ex:s ex:x.',
      about('w', 's'),
      '',
      false,
    ],
    [
      'an inverse path to the values',
      owner +
        '[sh:path ex:r; sh:node [sh:property [sh:path [sh:inversePath ex:p]; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1]]].',
      'ex:n a ex:A; ex:r ex:v. ex:w ex:p ex:v; a ex:B.',
      about('w', 'a'),
      '',
      false,
    ],
    [
      'a qualified shape in a qualified shape',
      owner +
        '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:path ex:q; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1]; sh:qualifiedMinCount 1]]].',
      'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w. ex:w ex:q ex:z. ex:z a ex:B.',
      about('z', 'a'),
      '',
      false,
    ],
    [
      'two levels down',
      owner +
        '[sh:path ex:r; sh:node [sh:property [sh:path ex:t; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1]]]]].',
      'ex:n a ex:A; ex:r ex:v. ex:v ex:t ex:u. ex:u ex:p ex:w. ex:w a ex:B.',
      about('w', 'a'),
      '',
      false,
    ],
    [
      'a class past a path',
      owner +
        '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:property [sh:path ex:s; sh:class ex:C]]; sh:qualifiedMinCount 1]]].',
      'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w. ex:w ex:s ex:x. ex:x a ex:C.',
      about('x', 'a'),
      '',
      false,
    ],
    [
      'an unrelated change',
      owner +
        '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:property [sh:path ex:s; sh:class ex:C]]; sh:qualifiedMinCount 1]]].',
      'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w. ex:w ex:s ex:x. ex:x a ex:C.',
      () => false,
      'ex:n ex:label "x".',
      true,
    ],
    [
      'an inserted type',
      owner +
        '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMaxCount 0]]].',
      'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w.',
      () => false,
      'ex:w a ex:B.',
      false,
    ],
  ] as const)(
    'agrees for a qualified value shape below a value node with %s',
    async (_case, shapes, data, deletes, insert, valid) => {
      expect((await expectSameErrors(shapes, data, deletes, insert)).valid).toBe(valid);
    },
  );

  // shacl-engine 1.1.3 applies every value of sh:not; the analysis reads below each of them. Each value
  // reads a predicate of its own, so a change that only one of them sees tests that value's read.
  it.each([
    ['the first', 'ex:v ex:q ex:x.'],
    ['the second', 'ex:v ex:s ex:x.'],
  ] as const)('agrees for a change below %s of two values of sh:not', async (_value, insert) => {
    const shapes =
      owner +
      '[sh:path ex:p; sh:not ex:NQ, ex:NS]. ex:NQ sh:property [sh:path ex:q; sh:minCount 1]. ex:NS sh:property [sh:path ex:s; sh:minCount 1].';
    expect(
      (await expectSameErrors(shapes, 'ex:n a ex:A; ex:p ex:v.', () => false, insert)).valid,
    ).toBe(false);
  });

  // A disjoint qualified value shape compares each value with the sibling shapes, which the analysis
  // does not model, so such shapes validate in full (the worker refuses the construct while it is true).
  it('validates disjoint qualified value shapes in full', () => {
    const model = analyzeShapes(
      parse(
        owner +
          '[sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true].',
        1,
      ),
    );
    expect(model).toMatchObject({ incremental: false, reason: 'sh:qualifiedValueShapesDisjoint' });
  });

  // The analysis knows what each SHACL predicate reads from the description of the constructs
  // (shacl-constructs.ts). One that the description lacks could read anything, so such shapes
  // validate in full; the worker refuses them before that. Metadata such as sh:name is described.
  it('validates shapes with an unknown SHACL construct in full', () => {
    const shapes = (parameter: string) =>
      analyzeShapes(parse(`${owner}[sh:path ex:p; ${parameter}; sh:minCount 1].`, 1));
    expect(shapes('sh:unknownConstruct ex:B')).toMatchObject({
      incremental: false,
      reason: 'an unknown SHACL construct',
    });
    expect(shapes('sh:name "p"')).toMatchObject({ incremental: true });
  });

  // Collecting a qualified value shape twice per level doubled the work at every level of nesting.
  it('analyses nested qualified value shapes without doubling the work per level', () => {
    let chain = '[sh:class ex:B]';
    for (let level = 0; level < 12; level++)
      chain = `[sh:path ex:p${level}; sh:qualifiedValueShape ${chain}; sh:qualifiedMinCount 1]`;
    const model = analyzeShapes(
      parse(`${owner}[sh:path ex:r; sh:node [sh:property ${chain}]].`, 1),
    );
    expect(model.incremental).toBe(true);
    // Twelve levels: about two hundred patterns, against more than twenty thousand when doubled.
    expect(model.patterns.length).toBeLessThan(1000);
  });

  // An RDF list node in data stays an IRI in both modes: only the lists and paths of the shapes are
  // blank nodes to the worker, so a node's term kind does not depend on which of its triples the
  // subgraph holds (#75).
  it.each([
    ['sh:node [sh:nodeKind sh:IRI]', true],
    ['sh:node [sh:nodeKind sh:BlankNode]', false],
    ['sh:nodeKind sh:IRI', true],
    ['sh:nodeKind sh:BlankNode', false],
    ['sh:pattern "^https://incremental"', true],
    ['sh:in (ex:v)', true],
  ] as const)('agrees for %s on an RDF list node in data as a value', async (constraint, valid) => {
    const shapes = `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; ${constraint}].`;
    expect(
      (
        await expectSameErrors(
          shapes,
          'ex:v rdf:first ex:x; rdf:rest rdf:nil. ex:f a ex:A.',
          () => false,
          'ex:f ex:p ex:v.',
        )
      ).valid,
    ).toBe(valid);
  });

  it.each([
    ['sh:IRI', true],
    ['sh:BlankNode', false],
  ] as const)(
    'agrees for sh:nodeKind %s on an RDF list node in data as a value of a nested property shape',
    async (kind, valid) => {
      const shapes = `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:nodeKind ${kind}]]].`;
      const data = 'ex:n a ex:A; ex:r ex:v. ex:L rdf:first ex:x; rdf:rest rdf:nil.';
      expect((await expectSameErrors(shapes, data, () => false, 'ex:v ex:p ex:L.')).valid).toBe(
        valid,
      );
    },
  );

  // A node of a shape's list is a blank node to the engine; the focus set and the report use its IRI.
  it('agrees for a node of a list of the shapes as a focus node, and names it by its IRI', async () => {
    const shapes =
      'ex:S1 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; sh:in ex:l1]. ex:l1 rdf:first ex:x; rdf:rest rdf:nil. ex:S2 a sh:NodeShape; sh:targetObjectsOf ex:subject; sh:class ex:Patient.';
    const full = await expectSameErrors(
      shapes,
      'ex:n a ex:A.',
      () => false,
      'ex:o ex:subject ex:l1.',
    );
    expect(full.errors.map((error) => [error.code, error.focusNode])).toEqual([
      ['ClassMismatch', EX + 'l1'],
    ]);
  });

  // The pattern holds for the label that the engine has for such a node, and the next one for its IRI (#221).
  it.each([
    'sh:pattern "^[0-9a-f]{64}$"',
    'sh:pattern "^https://incremental"',
    'sh:minLength 1',
    'sh:maxLength 100',
  ])(
    'agrees that %s does not hold for a node of a list of the shapes as a value',
    async (constraint) => {
      const shapes = `ex:S1 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; ${constraint}]. ex:S2 a sh:NodeShape; sh:in ex:l1. ex:l1 rdf:first ex:x; rdf:rest rdf:nil.`;
      const full = await expectSameErrors(shapes, 'ex:n a ex:A.', () => false, 'ex:n ex:p ex:l1.');
      expect(full.errors.map((error) => error.focusNode)).toEqual([EX + 'n']);
    },
  );

  it('agrees for an RDF list node in data as a focus node, and names it by its IRI', async () => {
    const shapes =
      'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:name; sh:minCount 1].';
    const data = 'ex:item rdf:first ex:x; rdf:rest rdf:nil; a ex:A; ex:name "n".';
    const full = await expectSameErrors(shapes, data, (t) => t.predicate.value === EX + 'name');
    expect(full.errors.map((error) => [error.code, error.focusNode])).toEqual([
      ['MinCountViolation', EX + 'item'],
    ]);
  });
  // A literal is a node like an IRI, and a literal and an IRI of the same spelling are two nodes (#124).
  const email = (constraint: string) =>
    `ex:S a sh:NodeShape; sh:targetObjectsOf ex:email; ${constraint}.`;
  it.each([
    [
      'an invalid literal',
      email('sh:pattern "@"'),
      'ex:a ex:email "a@example.org".',
      'ex:b ex:email "not-an-address".',
      false,
    ],
    [
      'a valid literal',
      email('sh:pattern "@"'),
      'ex:a ex:email "a@example.org".',
      'ex:b ex:email "b@example.org".',
      true,
    ],
    [
      'an IRI next to a literal of its spelling',
      email('sh:nodeKind sh:Literal'),
      'ex:a ex:email "https://incremental.test/x".',
      'ex:b ex:email ex:x.',
      false,
    ],
    [
      'a literal next to an IRI of its spelling',
      email('sh:nodeKind sh:IRI'),
      'ex:a ex:email ex:x.',
      'ex:b ex:email "https://incremental.test/x".',
      false,
    ],
    [
      'a literal that only spells a valid IRI target',
      email('sh:nodeKind sh:IRI'),
      'ex:a ex:email ex:x.',
      'ex:b ex:other "https://incremental.test/x".',
      true,
    ],
  ] as const)('agrees for an object target with %s', async (_case, shapes, data, insert, valid) => {
    expect((await expectSameErrors(shapes, data, () => false, insert)).valid).toBe(valid);
  });

  // The uniqueness idiom: from an item to its id and back to every item with that id.
  const unique =
    'ex:S a sh:NodeShape; sh:targetClass ex:Item; sh:property [sh:path (ex:id [sh:inversePath ex:id]); sh:maxCount 1].';
  it.each([
    [
      'a literal id given twice',
      'ex:a a ex:Item; ex:id "1". ex:b a ex:Item.',
      () => false,
      'ex:b ex:id "1".',
      2,
    ],
    [
      'a literal id taken over from another',
      'ex:a a ex:Item; ex:id "1". ex:b a ex:Item; ex:id "2".',
      about('b', 'id'),
      'ex:b ex:id "1".',
      2,
    ],
    [
      'a literal id given once',
      'ex:a a ex:Item; ex:id "1". ex:b a ex:Item.',
      () => false,
      'ex:b ex:id "2".',
      0,
    ],
    [
      'an IRI id given twice',
      'ex:a a ex:Item; ex:id ex:one. ex:b a ex:Item.',
      () => false,
      'ex:b ex:id ex:one.',
      2,
    ],
    [
      'an IRI next to a literal id of its spelling',
      'ex:a a ex:Item; ex:id "https://incremental.test/one". ex:b a ex:Item.',
      () => false,
      'ex:b ex:id ex:one.',
      0,
    ],
    [
      'a literal id of another datatype',
      'ex:a a ex:Item; ex:id "1". ex:b a ex:Item.',
      () => false,
      'ex:b ex:id 1.',
      0,
    ],
  ] as const)(
    'agrees for the uniqueness idiom with %s',
    async (_case, data, deletes, insert, errors) => {
      expect((await expectSameErrors(unique, data, deletes, insert)).errors).toHaveLength(errors);
    },
  );

  // A planned literal object is found by the planned reader: here the dry run's new item reaches the
  // first item through the shared literal, and that item's path goes on to a typed node.
  it('agrees for a path through a planned literal value to a node of another item', async () => {
    const shapes =
      'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path (ex:q [sh:inversePath ex:q] ex:r); sh:class ex:C].';
    const data = 'ex:a a ex:A; ex:q "1"; ex:r ex:n1. ex:n1 a ex:C. ex:b ex:r ex:n2. ex:n2 a ex:C.';
    expect((await expectSameErrors(shapes, data, () => false, 'ex:b ex:q "1".')).valid).toBe(true);
  });

  it.each([
    ['a second literal pointing at it', 'ex:c ex:p "https://incremental.test/n".', false],
    ['an IRI of its spelling pointing at it', 'ex:c ex:p ex:n.', true],
  ] as const)('agrees for a literal target node with %s', async (_case, insert, valid) => {
    const shapes =
      'ex:S a sh:NodeShape; sh:targetNode "https://incremental.test/n"; sh:property [sh:path [sh:inversePath ex:p]; sh:maxCount 1].';
    expect(
      (
        await expectSameErrors(
          shapes,
          'ex:a ex:p "https://incremental.test/n". ex:b ex:p ex:n.',
          () => false,
          insert,
        )
      ).valid,
    ).toBe(valid);
  });

  // The worker validates the targets among the focus nodes by term: a target that only shares its
  // spelling with a focus node is unaffected, and the subgraph does not hold what it reads.
  it.each([
    [
      'a literal target, for a change to the IRI of its spelling',
      'ex:S a sh:NodeShape; sh:targetNode "https://incremental.test/n"; sh:property [sh:path [sh:inversePath ex:p]; sh:minCount 1].',
      'ex:a ex:p "https://incremental.test/n".',
      'ex:n ex:q ex:z.',
    ],
    [
      'an IRI target, for a change to a literal of its spelling',
      'ex:S a sh:NodeShape; sh:targetNode ex:n; sh:property [sh:path [sh:inversePath ex:p]; sh:minCount 1].',
      'ex:a ex:p ex:n.',
      'ex:b ex:p "https://incremental.test/n".',
    ],
  ] as const)('does not validate %s', async (_case, shapes, data, insert) => {
    expect((await expectSameErrors(shapes, data, () => false, insert)).valid).toBe(true);
  });

  it('finds the literal focus nodes of a change, and not the IRIs of their spelling', async () => {
    const shapes = parse(email('sh:pattern "@"'), 1);
    const model = analyzeShapes(shapes);
    const change = { deleted: [], inserted: [fact('2', 'b', 'email', EX + 'x', true)] };
    const focus = await affectedFocusNodes(
      model,
      change,
      memoryReader([...shapes, fact('1', 'a', 'email', 'x')]),
      UNBOUNDED,
    );
    expect(focus).toEqual(
      expect.arrayContaining([
        { type: 'literal', value: EX + 'x', datatype: XSD + 'string' },
        { type: 'iri', value: EX + 'b' },
      ]),
    );
    expect(focus).toHaveLength(2);
  });

  // One sample per parameter of the description of the supported constructs (shacl-constructs.ts),
  // whose change touches what the parameter reads: past the focus node where it reads there. A
  // parameter added to the description without a sample fails the type check and the first test,
  // and one whose reads the description does not model fails its own (#141).
  const A = 'ex:S sh:targetClass ex:A; sh:property';
  /** A shape on the value node `ex:b` of `ex:r`, for the parameters that read its triples. */
  const onValueNode = (shape: string) =>
    `ex:S sh:targetClass ex:A; sh:property [sh:path ex:r; sh:node [${shape}]].`;
  const SAMPLES = {
    targetClass: {
      shapes: 'ex:S sh:targetClass ex:A; sh:property [sh:path ex:p; sh:minCount 1].',
      data: 'ex:a ex:q ex:x.',
      insert: 'ex:a a ex:A.',
      valid: false,
    },
    // ex:a keeps a triple: one whose triples are all deleted is #74.
    targetNode: {
      shapes: 'ex:S sh:targetNode ex:a; sh:property [sh:path ex:p; sh:minCount 1].',
      data: 'ex:a ex:p ex:x; ex:q ex:y.',
      deletes: ['a', 'p'],
      valid: false,
    },
    targetSubjectsOf: {
      shapes: 'ex:S sh:targetSubjectsOf ex:q; sh:property [sh:path ex:p; sh:minCount 1].',
      data: 'ex:b ex:r ex:x.',
      insert: 'ex:a ex:q ex:x.',
      valid: false,
    },
    targetObjectsOf: {
      shapes: 'ex:S sh:targetObjectsOf ex:q; sh:property [sh:path ex:p; sh:minCount 1].',
      data: 'ex:b ex:r ex:x.',
      insert: 'ex:b ex:q ex:a.',
      valid: false,
    },
    node: {
      shapes: `${A} [sh:path ex:p; sh:node ex:N]. ex:N sh:property [sh:path ex:q; sh:minCount 1].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v ex:q ex:w.',
      deletes: ['v', 'q'],
      valid: false,
    },
    property: {
      shapes: `${A} [sh:path ex:p; sh:property [sh:path ex:q; sh:minCount 1]].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v ex:q ex:w.',
      deletes: ['v', 'q'],
      valid: false,
    },
    not: {
      shapes: `${A} [sh:path ex:p; sh:not [sh:class ex:C]].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      insert: 'ex:v a ex:C.',
      valid: false,
    },
    and: {
      shapes: `${A} [sh:path ex:p; sh:and ([sh:class ex:C] [sh:property [sh:path ex:q; sh:minCount 1]])].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v a ex:C; ex:q ex:w.',
      deletes: ['v', 'q'],
      valid: false,
    },
    or: {
      shapes: `${A} [sh:path ex:p; sh:or ([sh:class ex:C] [sh:class ex:D])].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v a ex:C.',
      deletes: ['v', 'a'],
      valid: false,
    },
    xone: {
      shapes: `${A} [sh:path ex:p; sh:xone ([sh:class ex:C] [sh:class ex:D])].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v a ex:C.',
      insert: 'ex:v a ex:D.',
      valid: false,
    },
    qualifiedValueShape: {
      shapes: `${A} [sh:path ex:p; sh:qualifiedValueShape [sh:property [sh:path ex:q; sh:minCount 1]]; sh:qualifiedMinCount 1].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v ex:q ex:w.',
      deletes: ['v', 'q'],
      valid: false,
    },
    qualifiedMinCount: {
      shapes: `${A} [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:C]; sh:qualifiedMinCount 1].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v a ex:C.',
      deletes: ['a', 'p'],
      valid: false,
    },
    qualifiedMaxCount: {
      shapes: `${A} [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:C]; sh:qualifiedMaxCount 1].`,
      data: 'ex:a a ex:A; ex:p ex:v, ex:w. ex:v a ex:C.',
      insert: 'ex:w a ex:C.',
      valid: false,
    },
    // true is refused (ADR 0004); false counts as without it.
    qualifiedValueShapesDisjoint: {
      shapes: `${A} [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:C]; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint false].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v a ex:C.',
      deletes: ['v', 'a'],
      valid: false,
    },
    class: {
      shapes: `${A} [sh:path ex:p; sh:class ex:C].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v a ex:C.',
      deletes: ['v', 'a'],
      valid: false,
    },
    datatype: {
      shapes: `${A} [sh:path ex:p; sh:datatype xsd:integer].`,
      data: 'ex:a a ex:A; ex:p 1.',
      insert: 'ex:a ex:p "x".',
      valid: false,
    },
    nodeKind: {
      shapes: `${A} [sh:path ex:p; sh:nodeKind sh:IRI].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      insert: 'ex:a ex:p "x".',
      valid: false,
    },
    minCount: {
      shapes: `${A} [sh:path ex:p; sh:minCount 1].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      deletes: ['a', 'p'],
      valid: false,
    },
    maxCount: {
      shapes: `${A} [sh:path ex:p; sh:maxCount 1].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      insert: 'ex:a ex:p ex:w.',
      valid: false,
    },
    minExclusive: {
      shapes: `${A} [sh:path ex:p; sh:minExclusive 1].`,
      data: 'ex:a a ex:A; ex:p 2.',
      insert: 'ex:a ex:p 1.',
      valid: false,
    },
    minInclusive: {
      shapes: `${A} [sh:path ex:p; sh:minInclusive 1].`,
      data: 'ex:a a ex:A; ex:p 1.',
      insert: 'ex:a ex:p 0.',
      valid: false,
    },
    maxExclusive: {
      shapes: `${A} [sh:path ex:p; sh:maxExclusive 1].`,
      data: 'ex:a a ex:A; ex:p 0.',
      insert: 'ex:a ex:p 1.',
      valid: false,
    },
    maxInclusive: {
      shapes: `${A} [sh:path ex:p; sh:maxInclusive 1].`,
      data: 'ex:a a ex:A; ex:p 1.',
      insert: 'ex:a ex:p 2.',
      valid: false,
    },
    minLength: {
      shapes: `${A} [sh:path ex:p; sh:minLength 2].`,
      data: 'ex:a a ex:A; ex:p "ab".',
      insert: 'ex:a ex:p "a".',
      valid: false,
    },
    maxLength: {
      shapes: `${A} [sh:path ex:p; sh:maxLength 2].`,
      data: 'ex:a a ex:A; ex:p "ab".',
      insert: 'ex:a ex:p "abc".',
      valid: false,
    },
    flags: {
      shapes: `${A} [sh:path ex:p; sh:pattern "^a"; sh:flags "i"].`,
      data: 'ex:a a ex:A; ex:p "A".',
      insert: 'ex:a ex:p "b".',
      valid: false,
    },
    pattern: {
      shapes: `${A} [sh:path ex:p; sh:pattern "^a"].`,
      data: 'ex:a a ex:A; ex:p "ab".',
      insert: 'ex:a ex:p "b".',
      valid: false,
    },
    languageIn: {
      shapes: `${A} [sh:path ex:p; sh:languageIn ("en")].`,
      data: 'ex:a a ex:A; ex:p "x"@en.',
      insert: 'ex:a ex:p "y"@nl.',
      valid: false,
    },
    uniqueLang: {
      shapes: `${A} [sh:path ex:p; sh:uniqueLang true].`,
      data: 'ex:a a ex:A; ex:p "x"@en.',
      insert: 'ex:a ex:p "y"@en.',
      valid: false,
    },
    hasValue: {
      shapes: `${A} [sh:path ex:p; sh:hasValue ex:v].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      deletes: ['a', 'p'],
      valid: false,
    },
    in: {
      shapes: `${A} [sh:path ex:p; sh:in (ex:v ex:w)].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      insert: 'ex:a ex:p ex:x.',
      valid: false,
    },
    equals: {
      shapes: onValueNode('sh:property [sh:path ex:p; sh:equals ex:q]'),
      data: 'ex:a a ex:A; ex:r ex:b. ex:b ex:p ex:v; ex:q ex:v.',
      deletes: ['b', 'q'],
      valid: false,
    },
    disjoint: {
      shapes: onValueNode('sh:property [sh:path ex:p; sh:disjoint ex:q]'),
      data: 'ex:a a ex:A; ex:r ex:b. ex:b ex:p ex:v; ex:q ex:w.',
      insert: 'ex:b ex:q ex:v.',
      valid: false,
    },
    lessThan: {
      shapes: onValueNode('sh:property [sh:path ex:p; sh:lessThan ex:q]'),
      data: 'ex:a a ex:A; ex:r ex:b. ex:b ex:p 1; ex:q 2.',
      insert: 'ex:b ex:q 0.',
      valid: false,
    },
    lessThanOrEquals: {
      shapes: onValueNode('sh:property [sh:path ex:p; sh:lessThanOrEquals ex:q]'),
      data: 'ex:a a ex:A; ex:r ex:b. ex:b ex:p 1; ex:q 1.',
      insert: 'ex:b ex:q 0.',
      valid: false,
    },
    closed: {
      shapes: onValueNode('sh:closed true; sh:property [sh:path ex:p]'),
      data: 'ex:a a ex:A; ex:r ex:b. ex:b ex:p ex:v.',
      insert: 'ex:b ex:q ex:w.',
      valid: false,
    },
    // The type that the change adds is ignored; the other triple is not.
    ignoredProperties: {
      shapes: onValueNode(
        'sh:closed true; sh:ignoredProperties (rdf:type); sh:property [sh:path ex:p]',
      ),
      data: 'ex:a a ex:A; ex:r ex:b. ex:b ex:p ex:v.',
      insert: 'ex:b a ex:B; ex:q ex:w.',
      valid: false,
    },
    deactivated: {
      shapes: `${A} [sh:path ex:p; sh:minCount 1]. ex:T sh:targetClass ex:A; sh:deactivated true; sh:property [sh:path ex:q; sh:minCount 1].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      deletes: ['a', 'p'],
      valid: false,
    },
    // A warning does not block: the change leaves the dataset valid, with a warning.
    severity: {
      shapes: `${A} [sh:path ex:p; sh:minCount 1; sh:severity sh:Warning].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      deletes: ['a', 'p'],
      valid: true,
    },
    message: {
      shapes: `${A} [sh:path ex:p; sh:minCount 1; sh:message "Needs a p"].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      deletes: ['a', 'p'],
      valid: false,
    },
    name: {
      shapes: `${A} [sh:path ex:p; sh:minCount 1; sh:name "p"].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      deletes: ['a', 'p'],
      valid: false,
    },
    description: {
      shapes: `${A} [sh:path ex:p; sh:minCount 1; sh:description "The p"].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      deletes: ['a', 'p'],
      valid: false,
    },
    order: {
      shapes: `${A} [sh:path ex:p; sh:minCount 1; sh:order 1].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      deletes: ['a', 'p'],
      valid: false,
    },
    group: {
      shapes: `${A} [sh:path ex:p; sh:minCount 1; sh:group ex:G].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      deletes: ['a', 'p'],
      valid: false,
    },
    defaultValue: {
      shapes: `${A} [sh:path ex:p; sh:minCount 1; sh:defaultValue ex:v].`,
      data: 'ex:a a ex:A; ex:p ex:v.',
      deletes: ['a', 'p'],
      valid: false,
    },
    path: {
      shapes: `${A} [sh:path ex:p; sh:class ex:C].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v a ex:C.',
      insert: 'ex:a ex:p ex:w.',
      valid: false,
    },
    inversePath: {
      shapes: `${A} [sh:path [sh:inversePath ex:p]; sh:minCount 1].`,
      data: 'ex:a a ex:A. ex:b ex:p ex:a.',
      deletes: ['b', 'p'],
      valid: false,
    },
    alternativePath: {
      shapes: `${A} [sh:path [sh:alternativePath (ex:p ex:q)]; sh:minCount 1].`,
      data: 'ex:a a ex:A; ex:q ex:v.',
      deletes: ['a', 'q'],
      valid: false,
    },
    zeroOrOnePath: {
      shapes: `${A} [sh:path (ex:r [sh:zeroOrOnePath ex:p]); sh:class ex:C].`,
      data: 'ex:a a ex:A; ex:r ex:v. ex:v a ex:C; ex:p ex:w. ex:w a ex:C.',
      deletes: ['w', 'a'],
      valid: false,
    },
    // Without bound: validated in full.
    zeroOrMorePath: {
      shapes: `${A} [sh:path [sh:zeroOrMorePath ex:p]; sh:class ex:C].`,
      data: 'ex:a a ex:A, ex:C; ex:p ex:v. ex:v a ex:C.',
      deletes: ['v', 'a'],
      valid: false,
    },
    oneOrMorePath: {
      shapes: `${A} [sh:path [sh:oneOrMorePath ex:p]; sh:class ex:C].`,
      data: 'ex:a a ex:A; ex:p ex:v. ex:v a ex:C; ex:p ex:w. ex:w a ex:C.',
      deletes: ['w', 'a'],
      valid: false,
    },
  } satisfies Record<ShaclCoreParameter, ConstructSample>;

  it('has a sample for each supported SHACL Core parameter', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...SHACL_CORE_PARAMETERS].sort());
  });

  it.each(SHACL_CORE_PARAMETERS.map((name) => [name] as const))(
    'agrees on a change of what sh:%s reads',
    async (name) => {
      const sample: ConstructSample | undefined = SAMPLES[name];
      if (!sample) throw new Error(`No sample for sh:${name}`);
      const shapes = parse(sample.shapes, 1);
      expect(shapes.some((t) => t.predicate.value === SH + name)).toBe(true);
      const deletes = (t: CoreTriple) =>
        sample.deletes !== undefined && about(sample.deletes[0], sample.deletes[1])(t);
      if (SHACL_CORE_CONSTRUCTS[name].reads === 'unbounded path step') {
        expect(analyzeShapes(shapes)).toMatchObject({ incremental: false });
        const data = parse(sample.data, 1000);
        const result = await throughService([...shapes, ...data], {
          deleted: data.filter(deletes),
          inserted: sample.insert ? parse(sample.insert, 2000) : [],
        });
        expect(result.audited.valid).toBe(true);
        expect(result.full.valid).toBe(sample.valid);
        expect(errorKeys(result.written)).toEqual(errorKeys(result.full));
        expect(errorKeys(result.planned)).toEqual(errorKeys(result.full));
      } else {
        const result = await expectSameErrors(sample.shapes, sample.data, deletes, sample.insert);
        expect(result.valid).toBe(sample.valid);
      }
    },
  );

  // Two values of a parameter that the worker checks for each value (#78), with a change of what the
  // second value reads; past the focus node, as in the samples, but for sh:hasValue.
  const none = () => false;
  it.each([
    [
      'sh:hasValue',
      `${A} [sh:path ex:p; sh:hasValue ex:v, ex:w].`,
      'ex:a a ex:A; ex:p ex:v, ex:w.',
      (t: CoreTriple) => about('a', 'p')(t) && t.object.value === EX + 'w',
      '',
    ],
    [
      'sh:equals',
      onValueNode('sh:property [sh:path ex:p; sh:equals ex:q, ex:s]'),
      'ex:a a ex:A; ex:r ex:b. ex:b ex:p ex:v; ex:q ex:v; ex:s ex:v.',
      about('b', 's'),
      '',
    ],
    [
      'sh:equals on a node shape',
      onValueNode('sh:equals ex:q, ex:s'),
      'ex:a a ex:A; ex:r ex:b. ex:b ex:q ex:b; ex:s ex:b.',
      about('b', 's'),
      '',
    ],
    [
      'sh:disjoint',
      onValueNode('sh:property [sh:path ex:p; sh:disjoint ex:q, ex:s]'),
      'ex:a a ex:A; ex:r ex:b. ex:b ex:p ex:v; ex:q ex:w.',
      none,
      'ex:b ex:s ex:v.',
    ],
    [
      'sh:disjoint on a node shape',
      onValueNode('sh:disjoint ex:q, ex:s'),
      'ex:a a ex:A; ex:r ex:b. ex:b ex:q ex:w; ex:t ex:b.',
      none,
      'ex:b ex:s ex:b.',
    ],
    [
      'sh:lessThan',
      onValueNode('sh:property [sh:path ex:p; sh:lessThan ex:q, ex:s]'),
      'ex:a a ex:A; ex:r ex:b. ex:b ex:p 1; ex:q 2; ex:s 2.',
      none,
      'ex:b ex:s 0.',
    ],
    [
      'sh:lessThanOrEquals',
      onValueNode('sh:property [sh:path ex:p; sh:lessThanOrEquals ex:q, ex:s]'),
      'ex:a a ex:A; ex:r ex:b. ex:b ex:p 1; ex:q 1; ex:s 1; ex:t ex:x.',
      none,
      'ex:b ex:s 0.',
    ],
  ])(
    'agrees on a change of what the second value of %s reads',
    async (_name, shapes, data, deletes, insert) => {
      const result = await expectSameErrors(shapes, data, deletes, insert);
      expect(result.valid).toBe(false);
      expect(result.errors).toHaveLength(1);
    },
  );

  // Two lists of sh:and, sh:or and sh:xone, each a constraint of its own (#301), on the value node
  // ex:v, with a change of what the second list reads: for sh:and also of what the first reads, so
  // that each list has a result.
  const SECOND_LIST =
    '([sh:property [sh:path ex:q; sh:minCount 1]] [sh:property [sh:path ex:s; sh:minCount 1]])';
  it.each([
    [
      'sh:or',
      `${A} [sh:path ex:p; sh:or ([sh:class ex:C] [sh:class ex:D]); sh:or ${SECOND_LIST}].`,
      about('v', 'q'),
      '',
      1,
    ],
    [
      'sh:xone',
      `${A} [sh:path ex:p; sh:xone ([sh:class ex:C] [sh:class ex:D]); sh:xone ${SECOND_LIST}].`,
      none,
      'ex:v ex:s ex:x.',
      1,
    ],
    [
      'sh:and',
      `${A} [sh:path ex:p; sh:and ([sh:class ex:C]); sh:and ([sh:property [sh:path ex:q; sh:minCount 1]])].`,
      (t: CoreTriple) => about('v', 'a')(t) || about('v', 'q')(t),
      '',
      2,
    ],
  ] as const)(
    'agrees on a change of what the second list of %s reads',
    async (_name, shapes, deletes, insert, errors) => {
      const data = 'ex:a a ex:A; ex:p ex:v. ex:v a ex:C; ex:q ex:w.';
      const result = await expectSameErrors(shapes, data, deletes, insert);
      expect(result.valid).toBe(false);
      expect(result.errors).toHaveLength(errors);
    },
  );

  // shacl-engine validated a shape once for each focus node and value paths in a run, and where it
  // reached the shape there again, it replayed the results stored under the shape's own context:
  // without those of the shape's nested property shapes, and before the shape had them all when
  // the branches of sh:or, sh:xone and a qualified count shared it (#102). A full validation, one run
  // over all shapes, so missed violations and made some, also where an incremental validation, which
  // runs the shapes of each focus node on their own, did not (#76). The worker validates each visit of
  // a shape. The cases of #102, of #76, that reproduce it on the engine alone ("engine") and of
  // the review of #308, with two controls: the stored data before and the end state, which the change
  // between them reaches, and the errors that SHACL gives there, by focus node and component.
  const N = 'ex:N sh:property [sh:path ex:s; sh:minCount 1]. ';
  const N76 = 'ex:N sh:property [sh:path ex:p; sh:minCount 1]. ';
  const OR_OF_N = 'sh:or (ex:N [sh:nodeKind sh:IRI])';
  const FORM_3 =
    'ex:Q sh:property ex:QP. ex:QP sh:path ex:s; sh:minCount 1. ex:H sh:targetClass ex:Hand; sh:property ex:Pa, ex:Pb. ' +
    'ex:Pa sh:path ex:digit; sh:qualifiedValueShape ex:Q; sh:qualifiedMaxCount 9. ex:Pb sh:path ex:digit; sh:qualifiedValueShape ex:Q; sh:qualifiedMinCount 1.';
  const REVIEW_308 =
    'ex:S sh:targetClass ex:A; sh:or (ex:B1 ex:B2). ex:B1 sh:property ex:X. ex:B2 sh:property ex:X. ex:X sh:path ex:name; sh:minCount 1; sh:datatype xsd:string.';
  const QUALIFIED_76 =
    'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:property [sh:path ex:q; sh:minCount 1]]; sh:qualifiedMinCount 1].';
  it.each([
    [
      'engine form 1a and #102 form 1: sh:or and sh:node of one shape in one shape',
      `${N} ex:S a sh:NodeShape; sh:targetNode ex:a; ${OR_OF_N}; sh:node ex:N.`,
      '',
      'ex:a ex:p ex:b.',
      ['a Node'],
    ],
    [
      'engine form 1b: sh:node alone',
      `${N} ex:S a sh:NodeShape; sh:targetNode ex:a; sh:node ex:N.`,
      '',
      'ex:a ex:p ex:b.',
      ['a Node'],
    ],
    [
      'engine form 2: sh:or and sh:node of one shape in two root shapes',
      `${N} ex:S1 a sh:NodeShape; sh:targetNode ex:a; ${OR_OF_N}. ex:S2 a sh:NodeShape; sh:targetNode ex:a; sh:node ex:N.`,
      '',
      'ex:a ex:p ex:b.',
      ['a Node'],
    ],
    [
      'engine form 3: sh:or and sh:not of one shape in two root shapes',
      `${N} ex:S1 a sh:NodeShape; sh:targetNode ex:a; ${OR_OF_N}. ex:S2 a sh:NodeShape; sh:targetNode ex:a; sh:not ex:N.`,
      '',
      'ex:a ex:p ex:b.',
      [],
    ],
    [
      'engine form 5: sh:xone of two shapes that share a shape',
      'ex:M sh:property [sh:path ex:q; sh:maxCount 9]; sh:class ex:C. ex:X1 sh:node ex:M. ex:X2 sh:node ex:M. ex:S a sh:NodeShape; sh:targetNode ex:a; sh:xone (ex:X1 ex:X2).',
      '',
      'ex:a ex:p ex:b.',
      ['a Xone'],
    ],
    [
      '#102 form 1 with two property shapes on one path: sh:or and sh:node of one shape',
      `${N} ex:S a sh:NodeShape; sh:targetNode ex:a; sh:property [sh:path ex:p; ${OR_OF_N}], [sh:path ex:p; sh:node ex:N].`,
      '',
      'ex:a ex:p ex:b.',
      ['a Node'],
    ],
    [
      '#102 form 3: one named qualified value shape on two sibling property shapes',
      FORM_3,
      '',
      'ex:h a ex:Hand; ex:digit ex:d.',
      ['h QualifiedMinCount'],
    ],
    [
      '#76: two root shapes share a shape through sh:or and sh:node, and a deletion breaks it',
      `${N76} ex:S1 a sh:NodeShape; sh:targetClass ex:A; ${OR_OF_N}. ex:S2 a sh:NodeShape; sh:targetClass ex:A; sh:node ex:N.`,
      'ex:n a ex:A; ex:p ex:x.',
      'ex:n a ex:A.',
      ['n Node'],
    ],
    [
      '#76: two root shapes share a shape through sh:or and sh:not',
      `${N76} ex:S1 a sh:NodeShape; sh:targetClass ex:A; ${OR_OF_N}. ex:S2 a sh:NodeShape; sh:targetClass ex:A; sh:not ex:N.`,
      '',
      'ex:n a ex:A.',
      [],
    ],
    [
      '#76: two focus nodes of one shape share a qualified value',
      QUALIFIED_76,
      'ex:n1 a ex:A; ex:p ex:x, ex:x2. ex:x2 ex:q ex:y.',
      'ex:n1 a ex:A; ex:p ex:x, ex:x2. ex:x2 ex:q ex:y. ex:n2 a ex:A; ex:p ex:x.',
      ['n2 QualifiedMinCount'],
    ],
    [
      'the review of #308: sh:or of two shapes that share a property shape',
      REVIEW_308,
      '',
      'ex:n a ex:A; ex:name 1.',
      ['n Or'],
    ],
    [
      'a control: engine form 1a with data that conforms',
      `${N} ex:S a sh:NodeShape; sh:targetNode ex:a; ${OR_OF_N}; sh:node ex:N.`,
      '',
      'ex:a ex:p ex:b; ex:s ex:c.',
      [],
    ],
    [
      'a control: the review of #308 with data that conforms',
      REVIEW_308,
      '',
      'ex:n a ex:A; ex:name "x".',
      [],
    ],
  ] as const)(
    'gives the errors that SHACL gives where the engine replayed a shape: %s',
    async (_case, shapesTurtle, beforeTurtle, afterTurtle, errors) => {
      const shapes = parse(shapesTurtle, 1);
      const before = parse(beforeTurtle, 1000);
      const key = (t: CoreTriple) => JSON.stringify([t.subject, t.predicate, t.object]);
      const kept = new Set(before.map(key));
      const after = new Set(parse(afterTurtle, 1).map(key));
      const change: DatasetChange = {
        deleted: before.filter((t) => !after.has(key(t))),
        inserted: parse(afterTurtle, 2000).filter((t) => !kept.has(key(t))),
      };
      const model = analyzeShapes(shapes);
      expect(model.incremental).toBe(true);
      expect([...change.deleted, ...change.inserted].some((t) => isShapeChange(t, model))).toBe(
        false,
      );
      const validate = vi.spyOn(incremental, 'validate');
      const result = await throughService([...shapes, ...before], change);
      const subgraphs = validate.mock.calls.filter((call) => call[1]?.focus !== undefined).length;
      validate.mockRestore();
      const found = (each: ShapeValidationResult) =>
        each.errors
          .map(
            (error) =>
              `${error.focusNode!.slice(EX.length)} ${error.constraintComponent!.slice(SH.length, -'ConstraintComponent'.length)}`,
          )
          .sort();
      expect(found(result.full)).toEqual(errors);
      expect(result.full.valid).toBe(errors.length === 0);
      expect(errorKeys(result.written)).toEqual(errorKeys(result.full));
      expect(errorKeys(result.planned)).toEqual(errorKeys(result.full));
      // The written change and the dry run validated incrementally, each its focus nodes alone.
      expect(subgraphs).toBe(2);
    },
  );
});
