import { afterAll, describe, expect, it } from 'vitest';
import { Parser, type Term } from 'n3';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { affectedFocusNodes, focusSubgraph, plannedReader, type DatasetChange, type GraphReader } from '../../src/validation/shacl/core-incremental';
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

function memoryReader(triples: readonly CoreTriple[]): GraphReader {
  return {
    async triplesOfSubjects(nodes) {
      const wanted = new Set(nodes);
      return triples.filter((t) => wanted.has(t.subject.value));
    },
    async triplesWithObjects(predicates, nodes) {
      const p = new Set(predicates);
      const o = new Set(nodes);
      return triples.filter((t) => p.has(t.predicate.value) && t.object.type === 'iri' && o.has(t.object.value));
    },
  };
}

const errorKeys = (result: ShapeValidationResult) =>
  result.errors.map((e) => [e.focusNode, e.sourceShape, e.constraintComponent, e.path ?? ''].join(' | ')).sort();

describe('incremental validation is equivalent to full validation', () => {
  const service = new CoreValidationService({} as CoreDatasetRepository, {} as DatabaseService, parseEnv({ DB_HOST: 'test', DB_NAME: 'test', DB_USER: 'test', DB_SSL_MODE: 'disable', TLS_MODE: 'off', AUTH_DISABLED: 'true' }));
  afterAll(async () => service.onModuleDestroy());

  it('gives the same errors for random shapes, valid datasets, and changes', async () => {
    let compared = 0;
    let invalidChanges = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const next = random(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      // Few shapes per case, so that the reads of one shape do not hide a gap in another's.
      const chosen = new Set(Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(SHAPES)));
      const shapes = parse([...chosen].join(' '), 1);
      let id = 1000;
      const triple = (): CoreTriple => {
        const predicate = next() < 0.3 ? RDF_TYPE : pick(PREDICATES);
        const object = predicate === RDF_TYPE ? { type: 'iri' as const, value: pick(CLASSES) }
          : predicate === EX + 'q' && next() < 0.6 ? { type: 'literal' as const, value: String(Math.floor(next() * 3)), datatype: XSD + (next() < 0.8 ? 'integer' : 'string') }
          : predicate === EX + 's' && next() < 0.5 ? { type: 'literal' as const, value: pick(['a', 'b']), datatype: RDF_LANG_STRING, language: pick(['nl', 'en', 'fr']) }
          : { type: 'iri' as const, value: pick(NODES) };
        return { id: String(id++), subject: { type: 'iri', value: pick(NODES) }, predicate: { type: 'iri', value: predicate }, object };
      };
      // A valid dataset: random data, from which the triples of violating focus nodes are removed.
      let data = Array.from({ length: 6 + Math.floor(next() * 14) }, triple);
      for (let round = 0; round < 10; round++) {
        const result = await service.validate([...shapes, ...data]);
        if (result.valid) break;
        const failing = new Set(result.errors.map((e) => e.focusNode));
        data = data.filter((t) => !failing.has(t.subject.value) && !(t.object.type === 'iri' && failing.has(t.object.value) && next() < 0.5));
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
        const incremental = focus.size === 0
          ? { valid: true, errors: [], appliedShapeIds: [] }
          : await service.validate(subgraph, false, inspected.shapeTriples, undefined, false, [...focus]);
        expect({ seed, valid: incremental.valid, errors: errorKeys(incremental) }).toEqual({ seed, valid: full.valid, errors: errorKeys(full) });
      }
      compared++;
      if (!full.valid) invalidChanges++;
    }
    // The cases must exercise both outcomes.
    expect(compared).toBeGreaterThan(2000);
    expect(invalidChanges).toBeGreaterThan(300);
  }, 300_000);

  it('falls back for shapes whose reads are unbounded', () => {
    const model = analyzeShapes(parse('ex:S a sh:NodeShape; sh:targetClass ex:A; sh:property [sh:path [sh:zeroOrMorePath ex:p]; sh:class ex:B].', 1));
    expect(model).toMatchObject({ incremental: false, reason: 'a path of unbounded length' });
  });

  it('reads only the rdf:type of a node that sh:class checks, so other changes there do not spread', async () => {
    const shapes = parse('ex:S a sh:NodeShape; sh:targetSubjectsOf ex:inModel; sh:property [sh:path ex:inModel; sh:class ex:Model].', 1);
    const model = analyzeShapes(shapes);
    const t = (id: string, s: string, p: string, o: string, literal = false): CoreTriple => ({ id, subject: { type: 'iri', value: EX + s }, predicate: { type: 'iri', value: p.startsWith('http') ? p : EX + p }, object: literal ? { type: 'literal', value: o, datatype: XSD + 'string' } : { type: 'iri', value: EX + o } });
    const data = [t('1', 'model', RDF_TYPE, 'Model'), t('2', 'e1', 'inModel', 'model'), t('3', 'e2', 'inModel', 'model'), t('4', 'model', 'name', 'old', true)];
    const reader = memoryReader([...shapes, ...data]);
    const rename = await affectedFocusNodes(model, { deleted: [data[3]!], inserted: [t('5', 'model', 'name', 'new', true)] }, reader);
    expect([...rename]).toEqual([EX + 'model']);
    const retype = await affectedFocusNodes(model, { deleted: [data[0]!], inserted: [] }, reader);
    expect([...retype].sort()).toEqual([EX + 'e1', EX + 'e2', EX + 'model'].sort());
  });
});
