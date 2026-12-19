import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { ValueReadService } from '../src/infrastructure/onedb-values/value-read.service';
import { CoreDatasetRepository } from '../src/validation/shacl/core-dataset';
import { ShapeRepository } from '../src/validation/shacl/shape.repository';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';
import { ClientQueryMonitor } from './pg-query-overlap.helper';

// A transaction runs all its queries on one pooled client, and a pg client runs one query at a
// time: a query that starts while another one runs is queued, which pg 8 deprecates and pg 9 will
// refuse. These suites run the write, read and validation paths, with full and with incremental
// validation, and fail on any query that overlaps another on the same client.

const base = 'https://pg-client.test/';
const SH = 'http://www.w3.org/ns/shacl#',
  RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  XSD = 'http://www.w3.org/2001/XMLSchema#';
const iri = (value: string) => ({ term: '<' + value + '>' });
const t = (s: string, p: string, o: string) => ({
  subject: iri(s),
  predicate: iri(p),
  object: iri(o),
});
/** A triple with a literal object, given as a Turtle-like term. */
const l = (s: string, p: string, term: string) => ({
  subject: iri(s),
  predicate: iri(p),
  object: { term },
});

const shapes = [
  t(base + 'PersonShape', RDF + 'type', SH + 'NodeShape'),
  t(base + 'PersonShape', SH + 'targetClass', base + 'Person'),
  t(base + 'PersonShape', SH + 'property', base + 'NameShape'),
  t(base + 'NameShape', SH + 'path', base + 'name'),
  t(base + 'NameShape', SH + 'datatype', XSD + 'string'),
  l(base + 'NameShape', SH + 'maxCount', '1'),
  t(base + 'PersonShape', SH + 'property', base + 'AgeShape'),
  t(base + 'AgeShape', SH + 'path', base + 'age'),
  t(base + 'AgeShape', SH + 'datatype', XSD + 'integer'),
  t(base + 'LinkShape', RDF + 'type', SH + 'NodeShape'),
  t(base + 'LinkShape', SH + 'targetSubjectsOf', base + 'link'),
  t(base + 'LinkShape', SH + 'property', base + 'LinkTargetShape'),
  t(base + 'LinkTargetShape', SH + 'path', base + 'link'),
  t(base + 'LinkTargetShape', SH + 'class', base + 'Person'),
];
/** A person with values in several typed value tables, and a literal that needs an RDF annotation. */
const person = (id: string, name: string) => [
  t(base + id, RDF + 'type', base + 'Person'),
  l(base + id, base + 'name', JSON.stringify(name)),
  l(base + id, base + 'age', '42'),
  l(base + id, base + 'born', '"1984-05-06"^^xsd:date'),
  l(base + id, base + 'height', '"1.8"^^xsd:double'),
  l(base + id, base + 'active', 'true'),
  l(base + id, base + 'homepage', '"https://example.org/not-an-iri"'),
];

describe.each([false, true])(
  'One query at a time per PostgreSQL client (incremental validation: %s)',
  (incremental) => {
    const monitor = new ClientQueryMonitor();
    let app: NestFastifyApplication, db: DatabaseService;

    beforeAll(async () => {
      configureOneDbTestEnv();
      await ensureOneDbTestDatabase();
      process.env.SHACL_INCREMENTAL_VALIDATION = String(incremental);
      monitor.install();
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
      monitor.reset();
    });
    afterAll(async () => {
      await app?.close();
      monitor.uninstall();
      delete process.env.SHACL_INCREMENTAL_VALIDATION;
    });

    const batch = (items: unknown[], mode = 'all-or-nothing') =>
      app.inject({ method: 'POST', url: '/triples/batch', payload: { mode, items } });
    const mutate = (body: object) =>
      app.inject({ method: 'POST', url: '/triples/transaction', payload: body });
    const triplesOf = async (subject: string) =>
      (
        await app.inject({
          method: 'GET',
          url: `/triples?subjectType=uri&subjectValue=${encodeURIComponent(subject)}&limit=100`,
        })
      ).json().items as Array<{
        tripleId: string;
        subjectValueListId: string;
        predicateValueListId: string;
        objectValueListId: string;
        predicate: { rawValue: string };
      }>;
    const tripleId = async (subject: string, predicate: string) =>
      (await triplesOf(subject)).find((item) => item.predicate.rawValue === predicate)!.tripleId;
    /** Every query ran on a client of its own; and the monitor saw them, so it watches this app's pool. */
    const expectOneQueryAtATime = () => {
      expect(monitor.queries).toBeGreaterThan(0);
      expect(monitor.overlaps).toEqual([]);
      expect(monitor.warnings).toEqual([]);
    };
    const seed = async () => {
      expect(
        (await batch([...shapes, ...person('p', 'Pat'), t(base + 'x', base + 'link', base + 'p')]))
          .statusCode,
      ).toBe(201);
      monitor.reset();
    };

    it('detects two queries that overlap on one client (the monitor itself)', async () => {
      await db.transaction(async (executor) => {
        await Promise.all([executor.query('SELECT pg_sleep(0.02)'), executor.query('SELECT 1')]);
      });
      expect(monitor.overlaps).toEqual([{ sql: 'SELECT 1', running: ['SELECT pg_sleep(0.02)'] }]);
    });

    it('writes single triples and batches, and validates them before the commit', async () => {
      expect(
        (await batch([...shapes, ...person('p', 'Pat'), t(base + 'x', base + 'link', base + 'p')]))
          .statusCode,
      ).toBe(201);
      // With the shapes known, an incremental validation follows the link back to its subject.
      expect(
        (await batch([...person('q', 'Quinn'), t(base + 'y', base + 'link', base + 'q')]))
          .statusCode,
      ).toBe(201);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/triples',
            payload: l(base + 'r', base + 'note', '"https://example.org/literal"'),
          })
        ).statusCode,
      ).toBe(201);
      const bestEffort = await batch(
        [
          t(base + 'z', base + 'link', base + 'q'),
          t(base + 'w', base + 'link', base + 'nobody'),
          l(base + 'q', base + 'height', '"1.7"^^xsd:double'),
        ],
        'best-effort',
      );
      expect(bestEffort.json()).toMatchObject({ succeeded: 2, failed: 1 });
      expect((await batch([l(base + 'p', base + 'name', '"Second name"')])).statusCode).toBe(400);
      expectOneQueryAtATime();
    });

    it('replaces triples in a transaction, as a dry run and as a commit', async () => {
      await seed();
      const request = {
        deleteTripleIds: [
          await tripleId(base + 'p', base + 'name'),
          await tripleId(base + 'p', base + 'homepage'),
          await tripleId(base + 'p', RDF + 'type'),
        ],
        insert: [
          l(base + 'p', base + 'name', '"Pat Doe"'),
          l(base + 'p', base + 'homepage', '"https://example.org/other"'),
          t(base + 'p', RDF + 'type', base + 'Person'),
        ],
      };
      const preview = await mutate({ ...request, dryRun: true });
      expect(preview.json().validation.valid).toBe(true);
      expect(
        (
          await mutate({
            ...request,
            dryRun: false,
            expectedStateHash: preview.json().expectedStateHash,
          })
        ).statusCode,
      ).toBe(200);
      // Removing the type that the link requires fails, and rolls back.
      const invalid = { deleteTripleIds: [await tripleId(base + 'p', RDF + 'type')], insert: [] };
      const refused = await mutate({ ...invalid, dryRun: true });
      expect(refused.json().validation.valid).toBe(false);
      expect(
        (
          await mutate({
            ...invalid,
            dryRun: false,
            expectedStateHash: refused.json().expectedStateHash,
          })
        ).statusCode,
      ).toBe(400);
      expectOneQueryAtATime();
    });

    it('reads triples and subject graphs, with and without their RDF metadata', async () => {
      await seed();
      for (const includeMetadata of [true, false]) {
        const page = await app.inject({
          method: 'GET',
          url: `/triples?limit=100&includeMetadata=${includeMetadata}`,
        });
        expect(page.json().items.length).toBeGreaterThan(10);
        const search = await app.inject({
          method: 'POST',
          url: '/triples/subjects/search',
          payload: {
            patterns: [{ predicate: iri(RDF + 'type'), objects: [iri(base + 'Person')] }],
            includeMetadata,
          },
        });
        expect(search.json().items).toHaveLength(1);
      }
      const [first] = await triplesOf(base + 'p');
      expect(
        (await app.inject({ method: 'GET', url: '/triples/' + first!.tripleId })).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: 'GET', url: `/triples/subjects/${first!.subjectValueListId}` }))
          .statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/triples/subjects/${first!.subjectValueListId}/predicates/${first!.predicateValueListId}`,
          })
        ).statusCode,
      ).toBe(200);
      expectOneQueryAtATime();
    });

    it('audits the dataset and validates subjects', async () => {
      await seed();
      expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json().valid).toBe(
        true,
      );
      const subject = (await triplesOf(base + 'p'))[0]!.subjectValueListId;
      expect(
        (
          await app.inject({ method: 'POST', url: `/validation/subjects/${subject}/resolved` })
        ).json().valid,
      ).toBe(true);
      const shape = {
        id: base + 'ExplicitShape',
        targetClass: base + 'Person',
        properties: [{ path: base + 'name', datatype: 'xsd:string', minCount: 1 }],
      };
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/validation/subjects/${subject}`,
            payload: { shape },
          })
        ).json().valid,
      ).toBe(true);
      const resolved = await app.inject({
        method: 'GET',
        url: `/validation/subjects/${subject}/shapes?includeGraph=true`,
      });
      expect(resolved.json().shapes.map((item: { id: string }) => item.id)).toEqual([
        base + 'PersonShape',
      ]);
      expectOneQueryAtATime();
    });

    it('reads values, shapes and graph patterns inside a transaction', async () => {
      await seed();
      const values = app.get(ValueReadService),
        datasets = app.get(CoreDatasetRepository);
      const valueListIds = (await triplesOf(base + 'p')).flatMap((triple) => [
        triple.subjectValueListId,
        triple.predicateValueListId,
        triple.objectValueListId,
      ]);
      await db.transaction(async (executor) => {
        expect(
          new Set((await values.readValues(valueListIds, executor)).map((value) => value.dataType))
            .size,
        ).toBeGreaterThan(4);
        // The legacy shape adapter.
        expect(
          (await app.get(ShapeRepository).getShapeDefinitions(executor)).map((shape) => shape.id),
        ).toEqual([base + 'PersonShape']);
        const reader = datasets.reader(executor);
        const node = (value: string) => ({ type: 'iri' as const, value });
        const literal = (value: string, datatype: string) => ({
          type: 'literal' as const,
          value,
          datatype: 'http://www.w3.org/2001/XMLSchema#' + datatype,
        });
        expect(
          (
            await reader.triplesWithObjects(
              [base + 'link'],
              [node(base + 'p'), node(base + 'nobody')],
            )
          ).map((triple) => triple.subject.value),
        ).toEqual([base + 'x']);
        expect((await reader.triplesOfSubjects([node(base + 'p')])).length).toBe(7);
        // Literal nodes of three value tables: one lookup after the other.
        const literals = [
          literal('Pat', 'string'),
          literal('42', 'integer'),
          literal('1984-05-06', 'date'),
        ];
        expect(
          (await reader.triplesWithObjects([base + 'name', base + 'age', base + 'born'], literals))
            .map((triple) => triple.predicate.value)
            .sort(),
        ).toEqual([base + 'age', base + 'born', base + 'name']);
        expect(await reader.triplesOfSubjects(literals)).toEqual([]);
      });
      expectOneQueryAtATime();
    });
  },
);
