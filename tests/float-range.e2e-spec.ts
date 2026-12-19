import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  asRole,
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const EX = 'https://float-range.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const iri = (value: string) => ({ term: `<${value}>` });
const triple = (object: object, s = `${EX}s`, p = `${EX}value`) => ({
  subject: iri(s),
  predicate: iri(p),
  object,
});

// HD stores finite floats only. A value beyond the float range passed the check of finiteness before it
// was rounded to a float, and was stored as infinity, which read back as "Infinity" (#182).
describe('A float beyond the float range', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    authenticateAsTestClient(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = module.get(DatabaseService);
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
  });

  const post = (payload: object) => app.inject({ method: 'POST', url: '/triples', payload });
  const batch = (mode: string, items: object[]) =>
    app.inject({ method: 'POST', url: '/triples/batch', payload: { mode, items } });
  const transaction = (payload: object) =>
    app.inject({ method: 'POST', url: '/triples/transaction', payload });
  const objects = async () =>
    (await app.inject({ method: 'GET', url: '/triples?limit=100' }))
      .json()
      .items.map((item: { object: unknown }) => item.object);
  const floats = async () =>
    (await objects()).filter((object: { dataType: string }) => object.dataType === 'dtFloat');

  it.each([
    [
      'the term style (the steps of the issue)',
      { term: `"1e39"^^<${XSD}float>` },
      'must be a finite float lexical form',
    ],
    [
      'the term style, negative',
      { term: `"-1e39"^^<${XSD}float>` },
      'must be a finite float lexical form',
    ],
    ['the legacy style', { type: 'float', value: '3.5e38' }, 'must be a finite float lexical form'],
    ['a JSON number', { type: 'float', value: 1e39 }, 'must be a finite float value'],
  ])(
    'answers 400 for %s through every write route and in a dry run',
    async (_case, object, message) => {
      // The same answer as for "INF", which HD refuses as well.
      const inf = await post(triple({ term: `"INF"^^<${XSD}float>` }));
      expect(inf.statusCode).toBe(400);
      expect(inf.json().message).toContain('must be a finite float lexical form');

      const written = await post(triple(object));
      expect(written.statusCode, written.body).toBe(400);
      expect(written.json().message).toContain(message);
      expect((await batch('all-or-nothing', [triple(object)])).statusCode).toBe(400);
      expect((await batch('best-effort', [triple(object)])).json()).toMatchObject({
        succeeded: 0,
        failed: 1,
        items: [{ error: { statusCode: 400 } }],
      });
      const dryRun = await transaction({
        deleteTripleIds: [],
        insert: [triple(object)],
        dryRun: true,
      });
      expect(dryRun.statusCode, dryRun.body).toBe(400);
      expect(dryRun.json().message).toContain(message);
      expect(await objects()).toEqual([]);
    },
  );

  it('stores the largest float as before', async () => {
    const response = await post(triple({ term: `"3.4028235e38"^^<${XSD}float>` }));
    expect(response.statusCode, response.body).toBe(201);
    // PostgreSQL writes the largest float back as 3.4028235e+38.
    expect(await floats()).toEqual([
      expect.objectContaining({ rawValue: 3.4028235e38, rdfTerm: '"3.4028235e+38"^^xsd:float' }),
    ]);
  });

  // A value that an earlier version stored as infinity reads back in the canonical XSD form, which
  // sh:datatype xsd:float accepts.
  it.each([
    ['Infinity', 'INF'],
    ['-Infinity', '-INF'],
  ])('reads a stored %s back as %s', async (stored, read) => {
    expect(
      (
        await batch('all-or-nothing', [
          triple(iri(`${SH}NodeShape`), `${EX}S`, `${RDF}type`),
          triple(iri(`${EX}value`), `${EX}S`, `${SH}targetSubjectsOf`),
          triple(iri(`${EX}P`), `${EX}S`, `${SH}property`),
          triple(iri(`${EX}value`), `${EX}P`, `${SH}path`),
          triple(iri(`${XSD}float`), `${EX}P`, `${SH}datatype`),
        ])
      ).statusCode,
    ).toBe(201);
    expect((await post(triple({ term: `"1.5"^^<${XSD}float>` }))).statusCode).toBe(201);
    await db.query(asRole('onedb_owner', `UPDATE "dtFloat" SET "value" = '${stored}'::real`));
    expect(await floats()).toEqual([
      expect.objectContaining({ rawValue: read, rdfTerm: `"${read}"^^xsd:float` }),
    ]);
    expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json()).toMatchObject(
      { valid: true },
    );
  });

  // shacl-engine compares literals through rdf-literal, which reads "INF" as infinity since 2.1.0; with
  // 2.0.0 it read NaN, so a range constraint refused a stored infinity that it had accepted as "Infinity".
  it.each([
    ['Infinity', `"0"^^<${XSD}float>`, 'minInclusive'],
    ['-Infinity', `"0"^^<${XSD}float>`, 'maxInclusive'],
  ])(
    'judges a stored %s by a range constraint as the number it is',
    async (stored, bound, constraint) => {
      expect(
        (
          await batch('all-or-nothing', [
            triple(iri(`${SH}NodeShape`), `${EX}S`, `${RDF}type`),
            triple(iri(`${EX}value`), `${EX}S`, `${SH}targetSubjectsOf`),
            triple(iri(`${EX}P`), `${EX}S`, `${SH}property`),
            triple(iri(`${EX}value`), `${EX}P`, `${SH}path`),
            triple({ term: bound }, `${EX}P`, `${SH}${constraint}`),
          ])
        ).statusCode,
      ).toBe(201);
      const finite = stored === 'Infinity' ? '1.5' : '-1.5';
      expect((await post(triple({ term: `"${finite}"^^<${XSD}float>` }))).statusCode).toBe(201);
      // Only the data's value: the bound of the shape is a float too.
      await db.query(
        asRole(
          'onedb_owner',
          `UPDATE "dtFloat" SET "value" = '${stored}'::real WHERE "value" = ${finite}`,
        ),
      );
      expect(await floats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rawValue: stored === 'Infinity' ? 'INF' : '-INF' }),
        ]),
      );
      expect(
        (await app.inject({ method: 'POST', url: '/validation/dataset' })).json(),
      ).toMatchObject({ valid: true });
      // A full validation of every later write sees the stored infinity too.
      expect((await post(triple(iri(`${EX}o`), `${EX}other`, `${EX}link`))).statusCode).toBe(201);
    },
  );
});
