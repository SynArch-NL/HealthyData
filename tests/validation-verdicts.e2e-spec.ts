import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseService } from '../src/infrastructure/db/database.service';
import { resetOneDbTestData } from './onedb-test-db';
import { startTestApp } from './test-app.helper';
import { iri } from './triple-terms.helper';

const EX = 'https://verdicts.e2e/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const t = (subject: string, predicate: string, object: { term: string }) => ({
  subject: iri(subject),
  predicate: iri(predicate),
  object,
});

// Every test of the three validation routes expected valid: true, so a route that always answers it passed
// them all (#135).
describe('The validation routes report what does not conform', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;

  beforeAll(async () => {
    ({ app, db } = await startTestApp());
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
  });

  const post = async (url: string, payload?: object) => {
    const response = await app.inject({ method: 'POST', url, ...(payload ? { payload } : {}) });
    expect(response.statusCode, response.body).toBeLessThan(300);
    return response.json();
  };
  /** Stores the triples; the results are in their order. */
  const store = async (
    items: object[],
  ): Promise<Array<{ tripleId: string; subjectValueListId: string }>> =>
    (await post('/triples/batch', { mode: 'all-or-nothing', items })).items.map(
      (item: { triple: object }) => item.triple,
    );

  describe('for a store that does not conform', () => {
    let broken: string;
    let whole: string;

    // HD refuses a write that leaves the store invalid, so the name of ex:broken is deleted outside HD.
    beforeEach(async () => {
      const stored = await store([
        t(`${EX}broken`, `${RDF}type`, iri(`${EX}Person`)),
        t(`${EX}broken`, `${EX}name`, { term: '"B"' }),
        t(`${EX}whole`, `${RDF}type`, iri(`${EX}Person`)),
        t(`${EX}whole`, `${EX}name`, { term: '"W"' }),
        t(`${EX}S`, `${RDF}type`, iri(`${SH}NodeShape`)),
        t(`${EX}S`, `${SH}targetClass`, iri(`${EX}Person`)),
        t(`${EX}S`, `${SH}property`, iri(`${EX}P`)),
        t(`${EX}P`, `${SH}path`, iri(`${EX}name`)),
        t(`${EX}P`, `${SH}minCount`, { term: '1' }),
      ]);
      broken = stored[0]!.subjectValueListId;
      whole = stored[2]!.subjectValueListId;
      await db.query('DELETE FROM "Triples" WHERE "id" = $1', [stored[1]!.tripleId]);
    });

    const violation = {
      code: 'MinCountViolation',
      subject: `${EX}broken`,
      focusNode: `${EX}broken`,
      path: `${EX}name`,
      sourceShape: `${EX}P`,
      constraintComponent: `${SH}MinCountConstraintComponent`,
      severity: `${SH}Violation`,
      actualCount: 0,
    };

    it('POST /validation/dataset', async () => {
      const report = await post('/validation/dataset');
      expect(report).toMatchObject({ valid: false, conforms: false, appliedShapeIds: [`${EX}S`] });
      expect(report.errors).toEqual([expect.objectContaining(violation)]);
    });

    it('POST /validation/subjects/:id/resolved, for the subject that the violation is about and no other', async () => {
      const report = await post(`/validation/subjects/${broken}/resolved`);
      expect(report).toMatchObject({ valid: false, conforms: false, appliedShapeIds: [`${EX}S`] });
      expect(report.errors).toEqual([expect.objectContaining(violation)]);
      expect(await post(`/validation/subjects/${whole}/resolved`)).toMatchObject({
        valid: true,
        errors: [],
      });
    });
  });

  // Each constraint of the JSON shape, with a shape that the subject meets and one that it does not: a
  // translation to SHACL that leaves the constraint out accepts both.
  describe('POST /validation/subjects/:id, for each constraint of the JSON shape', () => {
    const id = `${EX}shapes/Order`;
    let subject: string;

    // ex:order/2 meets none of the shapes and has another class as well: a route that judges every subject of
    // the class, or the class of any subject, answers otherwise.
    beforeEach(async () => {
      const stored = await store([
        t(`${EX}order`, `${RDF}type`, iri(`${EX}Order`)),
        t(`${EX}order`, `${EX}status`, { term: '"open"' }),
        t(`${EX}order`, `${EX}label`, { term: '"besteld"@nl' }),
        t(`${EX}order`, `${EX}amount`, { term: '5' }),
        t(`${EX}order`, `${EX}customer`, iri(`${EX}customer/1`)),
        t(`${EX}customer/1`, `${RDF}type`, iri(`${EX}Customer`)),
        t(`${EX}order/2`, `${RDF}type`, iri(`${EX}Order`)),
        t(`${EX}order/2`, `${RDF}type`, iri(`${EX}Invoice`)),
      ]);
      subject = stored[0]!.subjectValueListId;
    });
    const validate = (properties: object[], targetClass = `${EX}Order`) =>
      post(`/validation/subjects/${subject}`, { shape: { id, targetClass, properties } });

    it.each<[string, string, object, object, object]>([
      [
        'class',
        'customer',
        { class: `${EX}Customer` },
        { class: `${EX}Supplier` },
        { code: 'ClassMismatch', expectedClass: `${EX}Supplier` },
      ],
      [
        'datatype',
        'amount',
        { datatype: 'xsd:integer' },
        { datatype: 'xsd:string' },
        { code: 'DatatypeMismatch', expectedDatatype: 'xsd:string', actualDatatype: 'xsd:integer' },
      ],
      [
        'datatype rdf:langString',
        'label',
        { datatype: 'rdf:langString' },
        { datatype: 'xsd:string' },
        {
          code: 'DatatypeMismatch',
          expectedDatatype: 'xsd:string',
          actualDatatype: 'rdf:langString',
        },
      ],
      [
        'nodeKind',
        'status',
        { nodeKind: 'sh:Literal' },
        { nodeKind: 'sh:IRI' },
        { code: 'NodeKindMismatch', expectedNodeKind: 'sh:IRI', actualNodeKind: 'literal' },
      ],
      [
        'minCount',
        'status',
        { minCount: 1 },
        { minCount: 2 },
        { code: 'MinCountViolation', actualCount: 1 },
      ],
      [
        'maxCount',
        'status',
        { maxCount: 1 },
        { maxCount: 0 },
        { code: 'MaxCountViolation', actualCount: 1 },
      ],
      [
        'in, with strings',
        'status',
        { in: [{ term: '"draft"' }, { term: '"open"' }] },
        { in: [{ term: '"draft"' }, { term: '"closed"' }] },
        { code: 'InViolation' },
      ],
      [
        'in, by the datatype of a value',
        'amount',
        { in: [{ term: '5' }] },
        { in: [{ term: '"5"' }] },
        { code: 'InViolation' },
      ],
      [
        'in, by the language of a value',
        'label',
        { in: [{ term: '"besteld"@nl' }] },
        { in: [{ term: '"besteld"@en' }] },
        { code: 'InViolation' },
      ],
      [
        'in, with IRIs',
        'customer',
        { in: [{ term: `<${EX}customer/1>` }] },
        { in: [{ term: `"${EX}customer/1"` }] },
        { code: 'InViolation' },
      ],
    ])('%s', async (_constraint, path, met, unmet, error) => {
      const property = { path: `${EX}${path}` };
      expect(await validate([{ ...property, ...met }])).toMatchObject({
        valid: true,
        conforms: true,
        errors: [],
        appliedShapeIds: [id],
      });
      const report = await validate([{ ...property, ...unmet }]);
      expect(report).toMatchObject({ valid: false, conforms: false, appliedShapeIds: [id] });
      expect(report.errors).toEqual([
        expect.objectContaining({
          ...error,
          subject: `${EX}order`,
          focusNode: `${EX}order`,
          path: property.path,
          sourceShape: `${id}/property/0`,
        }),
      ]);
    });

    it('reports each property of the shape that is not met', async () => {
      const report = await validate([
        { path: `${EX}status`, datatype: 'xsd:integer', maxCount: 0 },
        { path: `${EX}amount`, datatype: 'xsd:integer', minCount: 1 },
        { path: `${EX}delivery`, minCount: 1 },
      ]);
      expect(
        report.errors
          .map((error: { code: string; sourceShape: string }) => [error.sourceShape, error.code])
          .sort(),
      ).toEqual([
        [`${id}/property/0`, 'DatatypeMismatch'],
        [`${id}/property/0`, 'MaxCountViolation'],
        [`${id}/property/2`, 'MinCountViolation'],
      ]);
      expect(report.valid).toBe(false);
    });

    it('a subject of another class than targetClass', async () => {
      const report = await validate([], `${EX}Invoice`);
      expect(report).toMatchObject({ valid: false, appliedShapeIds: [id] });
      expect(report.errors).toEqual([
        expect.objectContaining({
          code: 'TargetClassMismatch',
          shapeId: id,
          subject: `${EX}order`,
        }),
      ]);
    });
  });

  // #206: list triples stored on the predicate that a path names do not make that path a list: the
  // route refuses the path and names it.
  it('POST /validation/subjects/:id refuses a path that carries stored list triples', async () => {
    const [subject] = await store([
      t(`${EX}s`, `${RDF}type`, iri(`${EX}T`)),
      t(`${EX}status`, `${RDF}first`, iri(`${EX}a`)),
      t(`${EX}status`, `${RDF}rest`, iri(`${RDF}nil`)),
    ]);
    const response = await app.inject({
      method: 'POST',
      url: `/validation/subjects/${subject!.subjectValueListId}`,
      payload: {
        shape: {
          id: `${EX}shapes/S`,
          targetClass: `${EX}T`,
          properties: [{ path: `${EX}status`, minCount: 1 }],
        },
      },
    });
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'InvalidShapesGraph',
      message: expect.stringContaining(`The path ${EX}status carries stored rdf:first`),
    });
  });
});
