import { afterAll, describe, expect, it } from 'vitest';
import { Parser, type Term } from 'n3';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { affectedFocusNodes, focusSubgraph, plannedReader, termKey, type DatasetChange, type GraphReader } from '../../src/validation/shacl/core-incremental';
import { analyzeShapes, isShapeChange } from '../../src/validation/shacl/core-read-patterns';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import type { ShapeValidationResult } from '../../src/validation/shacl/validation.types';
import { parseEnv } from '../../src/validation/env.schema';

const prefixes = '@prefix ex: <https://incremental.test/>. @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>. ';
const EX = 'https://incremental.test/';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';

/** Shapes as Turtle; blank nodes become IRIs, as HealthyData stores them. */
function parse(turtle: string, firstId: number): CoreTriple[] {
  const term = (value: Term) => value.termType === 'Literal'
    ? { type: 'literal' as const, value: value.value, datatype: value.datatype.value, ...(value.language ? { language: value.language } : {}) }
    : { type: 'iri' as const, value: value.termType === 'BlankNode' ? 'urn:skolem:' + value.value : value.value };
  return new Parser().parse(prefixes + turtle).map((q, index) => ({ id: String(firstId + index), subject: term(q.subject), predicate: term(q.predicate), object: term(q.object) }));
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
  'ex:S13 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path [sh:zeroOrOnePath ex:p]; sh:in (ex:n0 ex:n1 ex:n2 ex:n3 ex:n4 ex:n5)].',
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
      return triples.filter((t) => t.predicate.type === 'iri' && p.has(t.predicate.value) && o.has(termKey(t.object)));
    },
  };
}

const errorKeys = (result: ShapeValidationResult) =>
  result.errors.map((e) => [e.focusNode, e.sourceShape, e.constraintComponent, e.path ?? ''].join(' | ')).sort();

/** A triple about `ex:` nodes; `o` is a node, or a string literal when `literal`. */
const fact = (id: string, s: string, p: string, o: string, literal = false): CoreTriple => ({ id, subject: { type: 'iri', value: EX + s }, predicate: { type: 'iri', value: p.startsWith('http') ? p : EX + p }, object: literal ? { type: 'literal', value: o, datatype: XSD + 'string' } : { type: 'iri', value: EX + o } });

describe('incremental validation is equivalent to full validation', () => {
  const service = new CoreValidationService({} as CoreDatasetRepository, {} as DatabaseService, parseEnv({ DB_HOST: 'test', DB_NAME: 'test', DB_USER: 'test', DB_SSL_MODE: 'disable', TLS_MODE: 'off', AUTH_DISABLED: 'true' }));
  afterAll(async () => service.onModuleDestroy());

  /**
   * Validates a change of a valid dataset in full and incrementally (written and planned), expects the
   * same errors, and returns the full result. `deletes` picks the deleted triples from the data.
   */
  const expectSameErrors = async (shapesTurtle: string, dataTurtle: string, deletes: (t: CoreTriple) => boolean, insertTurtle = '') => {
    const shapes = parse(shapesTurtle, 1);
    const data = parse(dataTurtle, 1000);
    const before = [...shapes, ...data];
    const inspected = await service.validate(before, false, undefined, undefined, true);
    expect(inspected.valid).toBe(true);
    const model = analyzeShapes(inspected.shapeTriples ?? []);
    const change: DatasetChange = { deleted: data.filter(deletes), inserted: insertTurtle ? parse(insertTurtle, 2000) : [] };
    expect([...change.deleted, ...change.inserted].some((t) => isShapeChange(t, model))).toBe(false);
    const removed = new Set(change.deleted.map((t) => t.id));
    const after = [...before.filter((t) => !removed.has(t.id)), ...change.inserted];
    const full = await service.validate(after);
    for (const reader of [memoryReader(after), plannedReader(memoryReader(before), change)]) {
      const focus = await affectedFocusNodes(model, change, reader);
      const incremental = focus.length === 0
        ? { valid: true, errors: [], appliedShapeIds: [] }
        : await service.validate(await focusSubgraph(model, focus, reader), false, inspected.shapeTriples, undefined, false, focus);
      expect(errorKeys(incremental)).toEqual(errorKeys(full));
    }
    return full;
  };
  /** Matches a triple by its `ex:` subject and predicate (`a` for `rdf:type`). */
  const about = (s: string, p: string) => (t: CoreTriple) => t.subject.value === EX + s && t.predicate.value === (p === 'a' ? RDF_TYPE : EX + p);

  it('gives the same errors for random shapes, valid datasets, and changes', async () => {
    let compared = 0;
    let invalidChanges = 0;
    for (let seed = 1; seed <= 6000; seed++) {
      const next = random(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      // Few shapes per case, so that the reads of one shape do not hide a gap in another's.
      const chosen = new Set(Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(SHAPES)));
      const shapes = parse([...chosen].join(' '), 1);
      let id = 1000;
      const triple = (): CoreTriple => {
        const predicate = next() < 0.3 ? RDF_TYPE : pick(PREDICATES);
        // Literals also on the predicates that shapes target or follow, spelled like a node or a
        // class: the term kind, not the spelling, decides what they are (#124).
        const object = predicate === RDF_TYPE ? { type: next() < 0.1 ? 'literal' as const : 'iri' as const, value: pick(CLASSES) }
          : predicate === EX + 'q' && next() < 0.6 ? { type: 'literal' as const, value: String(Math.floor(next() * 3)), datatype: XSD + (next() < 0.8 ? 'integer' : 'string') }
          : predicate === EX + 's' && next() < 0.5 ? { type: 'literal' as const, value: pick(['a', 'b']), datatype: RDF_LANG_STRING, language: pick(['nl', 'en', 'fr']) }
          : (predicate === EX + 'p' || predicate === EX + 'r') && next() < 0.25 ? { type: 'literal' as const, value: pick(NODES), datatype: XSD + 'string' }
          : { type: 'iri' as const, value: pick(NODES) };
        return { id: String(id++), subject: { type: 'iri', value: pick(NODES) }, predicate: { type: 'iri', value: predicate }, object };
      };
      // A valid dataset: random data, from which the triples of violating focus nodes are removed.
      let data = Array.from({ length: 6 + Math.floor(next() * 14) }, triple);
      for (let round = 0; round < 10; round++) {
        const result = await service.validate([...shapes, ...data]);
        if (result.valid) break;
        // A failing literal is only an object; a failing IRI loses its own triples and some that refer to it.
        const failing = new Set(result.errors.map((e) => e.focusNode));
        data = data.filter((t) => !failing.has(t.subject.value) && !(failing.has(t.object.value) && (t.object.type === 'literal' || next() < 0.5)));
      }
      const before = [...shapes, ...data];
      const inspected = await service.validate(before, false, undefined, undefined, true);
      if (!inspected.valid) continue;
      const model = analyzeShapes(inspected.shapeTriples ?? []);
      expect(model.incremental).toBe(true);

      const deleted = data.filter(() => next() < 0.2);
      // Half of the new triples are about a node that others refer to, which tests the reads past the focus node.
      const referred = data.flatMap((t) => (t.object.type === 'iri' && NODES.includes(t.object.value) ? [t.object.value] : []));
      const inserted = Array.from({ length: Math.floor(next() * 4) }, () => {
        const added = triple();
        return referred.length > 0 && next() < 0.5 ? { ...added, subject: { type: 'iri' as const, value: pick(referred) } } : added;
      });
      const change: DatasetChange = { deleted, inserted };
      if ([...deleted, ...inserted].some((t) => isShapeChange(t, model))) continue;
      const removed = new Set(deleted.map((t) => t.id));
      const after = [...before.filter((t) => !removed.has(t.id)), ...inserted];

      const full = await service.validate(after);
      for (const reader of [memoryReader(after), plannedReader(memoryReader(before), change)]) {
        const focus = await affectedFocusNodes(model, change, reader);
        const subgraph = await focusSubgraph(model, focus, reader);
        const incremental = focus.length === 0
          ? { valid: true, errors: [], appliedShapeIds: [] }
          : await service.validate(subgraph, false, inspected.shapeTriples, undefined, false, focus);
        expect({ seed, valid: incremental.valid, errors: errorKeys(incremental) }).toEqual({ seed, valid: full.valid, errors: errorKeys(full) });
      }
      compared++;
      if (!full.valid) invalidChanges++;
    }
    // The cases must exercise both outcomes.
    expect(compared).toBeGreaterThan(4000);
    expect(invalidChanges).toBeGreaterThan(500);
  }, 300_000);

  it('falls back for shapes whose reads are unbounded', () => {
    const model = analyzeShapes(parse('ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path [sh:zeroOrMorePath ex:p]; sh:class ex:B].', 1));
    expect(model).toMatchObject({ incremental: false, reason: 'a path of unbounded length' });
  });

  it('reads only the rdf:type of a node that sh:class checks, so other changes there do not spread', async () => {
    const shapes = parse('ex:S a sh:NodeShape; sh:targetSubjectsOf ex:inModel; sh:property [sh:path ex:inModel; sh:class ex:Model].', 1);
    const model = analyzeShapes(shapes);
    const data = [fact('1', 'model', RDF_TYPE, 'Model'), fact('2', 'e1', 'inModel', 'model'), fact('3', 'e2', 'inModel', 'model'), fact('4', 'model', 'name', 'old', true)];
    const reader = memoryReader([...shapes, ...data]);
    const rename = await affectedFocusNodes(model, { deleted: [data[3]!], inserted: [fact('5', 'model', 'name', 'new', true)] }, reader);
    expect(rename.map((node) => node.value)).toEqual([EX + 'model']);
    const retype = await affectedFocusNodes(model, { deleted: [data[0]!], inserted: [] }, reader);
    expect(retype.map((node) => node.value).sort()).toEqual([EX + 'e1', EX + 'e2', EX + 'model'].sort());
  });

  // A nested shape on the value nodes reads only what its own constraints read there (#72).
  it.each([
    ['sh:or', 'sh:or ([sh:class ex:Person] [sh:class ex:User])'],
    ['sh:and', 'sh:and ([sh:class ex:User])'],
    ['sh:xone', 'sh:xone ([sh:class ex:Person] [sh:class ex:User])'],
    ['sh:not', 'sh:not [sh:class ex:Person]'],
    ['sh:node', 'sh:node [sh:class ex:User]'],
    ['sh:qualifiedValueShape', 'sh:qualifiedValueShape [sh:class ex:User]; sh:qualifiedMinCount 1'],
  ])('reads only the rdf:type of a node that a nested sh:class checks (%s)', async (_construct, constraint) => {
    const shapes = parse(`ex:S a sh:NodeShape; sh:targetSubjectsOf ex:attributedTo; sh:property [sh:path ex:attributedTo; ${constraint}].`, 1);
    const model = analyzeShapes(shapes);
    expect(model.incremental).toBe(true);
    const data = [fact('1', 'user', RDF_TYPE, 'User'), fact('2', 'r1', 'attributedTo', 'user'), fact('3', 'r2', 'attributedTo', 'user'), fact('4', 'user', 'name', 'old', true)];
    const reader = memoryReader([...shapes, ...data]);
    const rename = await affectedFocusNodes(model, { deleted: [data[3]!], inserted: [fact('5', 'user', 'name', 'new', true)] }, reader);
    expect(rename.map((node) => node.value)).toEqual([EX + 'user']);
    const retype = await affectedFocusNodes(model, { deleted: [data[0]!], inserted: [fact('6', 'user', RDF_TYPE, 'Person')] }, reader);
    expect(retype.map((node) => node.value).sort()).toEqual([EX + 'r1', EX + 'r2', EX + 'user'].sort());
  });

  it.each([
    ['sh:closed', 'sh:node [sh:closed true; sh:ignoredProperties (rdf:type)]'],
    ...['equals', 'disjoint', 'lessThan', 'lessThanOrEquals'].map((pair) => [`sh:${pair}`, `sh:node [sh:property [sh:path ex:knows; sh:${pair} ex:blocks]]`]),
  ])('still reads all triples of a nested node that %s checks', async (_constraint, nested) => {
    const shapes = parse(`ex:S a sh:NodeShape; sh:targetSubjectsOf ex:attributedTo; sh:property [sh:path ex:attributedTo; ${nested}].`, 1);
    const model = analyzeShapes(shapes);
    const data = [fact('1', 'user', RDF_TYPE, 'User'), fact('2', 'r1', 'attributedTo', 'user')];
    const change = await affectedFocusNodes(model, { deleted: [], inserted: [fact('3', 'user', 'blocks', 'r1')] }, memoryReader([...shapes, ...data]));
    expect(change.map((node) => node.value).sort()).toEqual([EX + 'r1', EX + 'user'].sort());
  });

  // shacl-engine 1.1.3 applies a qualified value shape below a value node to the qualified values
  // themselves (1.1.2 applied it to the value node of the enclosing context); the reads must reach them.
  const owner = 'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property ';
  it.each([
    ['a class', owner + '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1]]].', 'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w. ex:w a ex:B.', about('w', 'a'), '', false],
    ['a path', owner + '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:property [sh:path ex:s; sh:minCount 1]]; sh:qualifiedMinCount 1]]].', 'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w. ex:w ex:s ex:x.', about('w', 's'), '', false],
    ['an inverse path to the values', owner + '[sh:path ex:r; sh:node [sh:property [sh:path [sh:inversePath ex:p]; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1]]].', 'ex:n a ex:A; ex:r ex:v. ex:w ex:p ex:v; a ex:B.', about('w', 'a'), '', false],
    ['a qualified shape in a qualified shape', owner + '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:path ex:q; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1]; sh:qualifiedMinCount 1]]].', 'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w. ex:w ex:q ex:z. ex:z a ex:B.', about('z', 'a'), '', false],
    ['two levels down', owner + '[sh:path ex:r; sh:node [sh:property [sh:path ex:t; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1]]]]].', 'ex:n a ex:A; ex:r ex:v. ex:v ex:t ex:u. ex:u ex:p ex:w. ex:w a ex:B.', about('w', 'a'), '', false],
    ['a class past a path', owner + '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:property [sh:path ex:s; sh:class ex:C]]; sh:qualifiedMinCount 1]]].', 'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w. ex:w ex:s ex:x. ex:x a ex:C.', about('x', 'a'), '', false],
    ['an unrelated change', owner + '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:property [sh:path ex:s; sh:class ex:C]]; sh:qualifiedMinCount 1]]].', 'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w. ex:w ex:s ex:x. ex:x a ex:C.', () => false, 'ex:n ex:label "x".', true],
    ['an inserted type', owner + '[sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMaxCount 0]]].', 'ex:n a ex:A; ex:r ex:v. ex:v ex:p ex:w.', () => false, 'ex:w a ex:B.', false],
  ] as const)('agrees for a qualified value shape below a value node with %s', async (_case, shapes, data, deletes, insert, valid) => {
    expect((await expectSameErrors(shapes, data, deletes, insert)).valid).toBe(valid);
  });

  // shacl-engine 1.1.3 applies every value of sh:not; the analysis reads below each of them. Each value
  // reads a predicate of its own, so a change that only one of them sees tests that value's read.
  it.each([
    ['the first', 'ex:v ex:q ex:x.'],
    ['the second', 'ex:v ex:s ex:x.'],
  ] as const)('agrees for a change below %s of two values of sh:not', async (_value, insert) => {
    const shapes = owner + '[sh:path ex:p; sh:not ex:NQ, ex:NS]. ex:NQ sh:property [sh:path ex:q; sh:minCount 1]. ex:NS sh:property [sh:path ex:s; sh:minCount 1].';
    expect((await expectSameErrors(shapes, 'ex:n a ex:A; ex:p ex:v.', () => false, insert)).valid).toBe(false);
  });

  // A disjoint qualified value shape compares each value with the sibling shapes, which the analysis
  // does not model, so such shapes validate in full (the worker refuses the construct while it is true).
  it('validates disjoint qualified value shapes in full', () => {
    const model = analyzeShapes(parse(owner + '[sh:path ex:p; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true].', 1));
    expect(model).toMatchObject({ incremental: false, reason: 'sh:qualifiedValueShapesDisjoint' });
  });

  // Collecting a qualified value shape twice per level doubled the work at every level of nesting.
  it('analyses nested qualified value shapes without doubling the work per level', () => {
    let chain = '[sh:class ex:B]';
    for (let level = 0; level < 12; level++) chain = `[sh:path ex:p${level}; sh:qualifiedValueShape ${chain}; sh:qualifiedMinCount 1]`;
    const model = analyzeShapes(parse(`${owner}[sh:path ex:r; sh:node [sh:property ${chain}]].`, 1));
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
    expect((await expectSameErrors(shapes, 'ex:v rdf:first ex:x; rdf:rest rdf:nil. ex:f a ex:A.', () => false, 'ex:f ex:p ex:v.')).valid).toBe(valid);
  });

  it.each([
    ['sh:IRI', true],
    ['sh:BlankNode', false],
  ] as const)('agrees for sh:nodeKind %s on an RDF list node in data as a value of a nested property shape', async (kind, valid) => {
    const shapes = `ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:r; sh:node [sh:property [sh:path ex:p; sh:nodeKind ${kind}]]].`;
    const data = 'ex:n a ex:A; ex:r ex:v. ex:L rdf:first ex:x; rdf:rest rdf:nil.';
    expect((await expectSameErrors(shapes, data, () => false, 'ex:v ex:p ex:L.')).valid).toBe(valid);
  });

  // A node of a shape's list is a blank node to the engine; the focus set and the report use its IRI.
  it('agrees for a node of a list of the shapes as a focus node, and names it by its IRI', async () => {
    const shapes = 'ex:S1 a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:p; sh:in ex:l1]. ex:l1 rdf:first ex:x; rdf:rest rdf:nil. ex:S2 a sh:NodeShape; sh:targetObjectsOf ex:subject; sh:class ex:Patient.';
    const full = await expectSameErrors(shapes, 'ex:n a ex:A.', () => false, 'ex:o ex:subject ex:l1.');
    expect(full.errors.map((error) => [error.code, error.focusNode])).toEqual([['ClassMismatch', EX + 'l1']]);
  });

  it('agrees for an RDF list node in data as a focus node, and names it by its IRI', async () => {
    const shapes = 'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path ex:name; sh:minCount 1].';
    const data = 'ex:item rdf:first ex:x; rdf:rest rdf:nil; a ex:A; ex:name "n".';
    const full = await expectSameErrors(shapes, data, (t) => t.predicate.value === EX + 'name');
    expect(full.errors.map((error) => [error.code, error.focusNode])).toEqual([['MinCountViolation', EX + 'item']]);
  });
  // A literal is a node like an IRI, and a literal and an IRI of the same spelling are two nodes (#124).
  const email = (constraint: string) => `ex:S a sh:NodeShape; sh:targetObjectsOf ex:email; ${constraint}.`;
  it.each([
    ['an invalid literal', email('sh:pattern "@"'), 'ex:a ex:email "a@example.org".', 'ex:b ex:email "not-an-address".', false],
    ['a valid literal', email('sh:pattern "@"'), 'ex:a ex:email "a@example.org".', 'ex:b ex:email "b@example.org".', true],
    ['an IRI next to a literal of its spelling', email('sh:nodeKind sh:Literal'), 'ex:a ex:email "https://incremental.test/x".', 'ex:b ex:email ex:x.', false],
    ['a literal next to an IRI of its spelling', email('sh:nodeKind sh:IRI'), 'ex:a ex:email ex:x.', 'ex:b ex:email "https://incremental.test/x".', false],
    ['a literal that only spells a valid IRI target', email('sh:nodeKind sh:IRI'), 'ex:a ex:email ex:x.', 'ex:b ex:other "https://incremental.test/x".', true],
  ] as const)('agrees for an object target with %s', async (_case, shapes, data, insert, valid) => {
    expect((await expectSameErrors(shapes, data, () => false, insert)).valid).toBe(valid);
  });

  // The uniqueness idiom: from an item to its id and back to every item with that id.
  const unique = 'ex:S a sh:NodeShape; sh:targetClass ex:Item; sh:property [sh:path (ex:id [sh:inversePath ex:id]); sh:maxCount 1].';
  it.each([
    ['a literal id given twice', 'ex:a a ex:Item; ex:id "1". ex:b a ex:Item.', () => false, 'ex:b ex:id "1".', 2],
    ['a literal id taken over from another', 'ex:a a ex:Item; ex:id "1". ex:b a ex:Item; ex:id "2".', about('b', 'id'), 'ex:b ex:id "1".', 2],
    ['a literal id given once', 'ex:a a ex:Item; ex:id "1". ex:b a ex:Item.', () => false, 'ex:b ex:id "2".', 0],
    ['an IRI id given twice', 'ex:a a ex:Item; ex:id ex:one. ex:b a ex:Item.', () => false, 'ex:b ex:id ex:one.', 2],
    ['an IRI next to a literal id of its spelling', 'ex:a a ex:Item; ex:id "https://incremental.test/one". ex:b a ex:Item.', () => false, 'ex:b ex:id ex:one.', 0],
    ['a literal id of another datatype', 'ex:a a ex:Item; ex:id "1". ex:b a ex:Item.', () => false, 'ex:b ex:id 1.', 0],
  ] as const)('agrees for the uniqueness idiom with %s', async (_case, data, deletes, insert, errors) => {
    expect((await expectSameErrors(unique, data, deletes, insert)).errors).toHaveLength(errors);
  });

  // A planned literal object is found by the planned reader: here the dry run's new item reaches the
  // first item through the shared literal, and that item's path goes on to a typed node.
  it('agrees for a path through a planned literal value to a node of another item', async () => {
    const shapes = 'ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path (ex:q [sh:inversePath ex:q] ex:r); sh:class ex:C].';
    const data = 'ex:a a ex:A; ex:q "1"; ex:r ex:n1. ex:n1 a ex:C. ex:b ex:r ex:n2. ex:n2 a ex:C.';
    expect((await expectSameErrors(shapes, data, () => false, 'ex:b ex:q "1".')).valid).toBe(true);
  });

  it.each([
    ['a second literal pointing at it', 'ex:c ex:p "https://incremental.test/n".', false],
    ['an IRI of its spelling pointing at it', 'ex:c ex:p ex:n.', true],
  ] as const)('agrees for a literal target node with %s', async (_case, insert, valid) => {
    const shapes = 'ex:S a sh:NodeShape; sh:targetNode "https://incremental.test/n"; sh:property [sh:path [sh:inversePath ex:p]; sh:maxCount 1].';
    expect((await expectSameErrors(shapes, 'ex:a ex:p "https://incremental.test/n". ex:b ex:p ex:n.', () => false, insert)).valid).toBe(valid);
  });

  // The worker validates the targets among the focus nodes by term: a target that only shares its
  // spelling with a focus node is unaffected, and the subgraph does not hold what it reads.
  it.each([
    ['a literal target, for a change to the IRI of its spelling', 'ex:S a sh:NodeShape; sh:targetNode "https://incremental.test/n"; sh:property [sh:path [sh:inversePath ex:p]; sh:minCount 1].', 'ex:a ex:p "https://incremental.test/n".', 'ex:n ex:q ex:z.'],
    ['an IRI target, for a change to a literal of its spelling', 'ex:S a sh:NodeShape; sh:targetNode ex:n; sh:property [sh:path [sh:inversePath ex:p]; sh:minCount 1].', 'ex:a ex:p ex:n.', 'ex:b ex:p "https://incremental.test/n".'],
  ] as const)('does not validate %s', async (_case, shapes, data, insert) => {
    expect((await expectSameErrors(shapes, data, () => false, insert)).valid).toBe(true);
  });

  it('finds the literal focus nodes of a change, and not the IRIs of their spelling', async () => {
    const shapes = parse(email('sh:pattern "@"'), 1);
    const model = analyzeShapes(shapes);
    const change = { deleted: [], inserted: [fact('2', 'b', 'email', EX + 'x', true)] };
    const focus = await affectedFocusNodes(model, change, memoryReader([...shapes, fact('1', 'a', 'email', 'x')]));
    expect(focus).toEqual(expect.arrayContaining([{ type: 'literal', value: EX + 'x', datatype: XSD + 'string' }, { type: 'iri', value: EX + 'b' }]));
    expect(focus).toHaveLength(2);
  });
});
