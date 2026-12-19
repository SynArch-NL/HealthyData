import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const EX = 'https://nested-paths.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const iri = (value: string) => ({ term: `<${value}>` });
const triple = (s: string, p: string, o: string) => ({
  subject: iri(s),
  predicate: iri(p),
  object: iri(o),
});

// A constraint on a path that the engine does not follow was not checked: the shapes and the data of
// #116 were both accepted. HD now refuses the shapes, in both validation modes.
describe.each([false, true])(
  'A nested property path, with incremental validation %s',
  (incremental) => {
    let app: NestFastifyApplication;
    let db: DatabaseService;
    const batch = (items: object[]) =>
      app.inject({
        method: 'POST',
        url: '/triples/batch',
        payload: { mode: 'all-or-nothing', items },
      });

    beforeAll(async () => {
      configureOneDbTestEnv();
      await ensureOneDbTestDatabase();
      process.env.SHACL_INCREMENTAL_VALIDATION = String(incremental);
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
      delete process.env.SHACL_INCREMENTAL_VALIDATION;
    });

    const shape = (path: object[]) => [
      triple(`${EX}S`, `${RDF}type`, `${SH}NodeShape`),
      triple(`${EX}S`, `${SH}targetClass`, `${EX}T`),
      triple(`${EX}S`, `${SH}property`, `${EX}P`),
      triple(`${EX}P`, `${SH}path`, `${EX}inv`),
      {
        subject: iri(`${EX}P`),
        predicate: iri(`${SH}maxCount`),
        object: { term: '"0"^^<http://www.w3.org/2001/XMLSchema#integer>' },
      },
      ...path,
    ];

    it('refuses the shapes of the issue: an inverse path around an alternative path', async () => {
      const stored = await batch(
        shape([
          triple(`${EX}inv`, `${SH}inversePath`, `${EX}alt`),
          triple(`${EX}alt`, `${SH}alternativePath`, `${EX}l1`),
          triple(`${EX}l1`, `${RDF}first`, `${EX}p`),
          triple(`${EX}l1`, `${RDF}rest`, `${EX}l2`),
          triple(`${EX}l2`, `${RDF}first`, `${EX}q`),
          triple(`${EX}l2`, `${RDF}rest`, `${RDF}nil`),
        ]),
      );
      expect(stored.statusCode, stored.body).toBe(400);
      expect(stored.json()).toMatchObject({
        code: 'InvalidShapesGraph',
        message:
          'Unsupported SHACL path: a path operator or sequence where the engine evaluates only a predicate',
      });
    });

    it('checks the constraint on the flat inverse path (the control of the issue)', async () => {
      expect(
        (await batch(shape([triple(`${EX}inv`, `${SH}inversePath`, `${EX}p`)]))).statusCode,
      ).toBe(201);
      const written = await batch([
        triple(`${EX}t1`, `${RDF}type`, `${EX}T`),
        triple(`${EX}a`, `${EX}p`, `${EX}t1`),
      ]);
      expect(written.statusCode, written.body).toBe(400);
      expect(written.json().errors).toEqual([
        expect.objectContaining({ code: 'MaxCountViolation', focusNode: `${EX}t1` }),
      ]);
    });
  },
);
