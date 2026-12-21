import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseService } from '../src/infrastructure/db/database.service';
import { CoreValidationService } from '../src/validation/shacl/core-validation.service';
import { resetOneDbTestData } from './onedb-test-db';
import { startTestApp } from './test-app.helper';
import { t } from './triple-terms.helper';

const EX = 'https://path-edge-limit.e2e/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const LIMIT = 200;

// SHACL_MAX_PATH_EDGES (#281) through the routes that validate, in both modes: the edges that the
// paths of one validation follow, here one for each value of ex:n0, and the shape's own five when
// the worker compiles it. tests/validation/path-edge-limit.spec.ts has what counts.
const SHAPE = [
  t(`${EX}S`, RDF_TYPE, `${SH}NodeShape`),
  t(`${EX}S`, `${SH}targetNode`, `${EX}n0`),
  t(`${EX}S`, `${SH}property`, `${EX}P`),
  t(`${EX}P`, `${SH}path`, `${EX}p`),
  t(`${EX}P`, `${SH}nodeKind`, `${SH}IRI`),
];
const values = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => t(`${EX}n0`, `${EX}p`, `${EX}v${from + i}`));

describe.each([
  ['full', false],
  ['incremental', true],
])(
  'The bound on the edges of the paths of a validation, with %s validation',
  (_mode, incremental) => {
    let app: NestFastifyApplication;
    let db: DatabaseService;
    let core: CoreValidationService;

    beforeAll(async () => {
      process.env.SHACL_MAX_PATH_EDGES = String(LIMIT);
      process.env.SHACL_INCREMENTAL_VALIDATION = String(incremental);
      const started = await startTestApp();
      ({ app, db } = started);
      core = started.module.get(CoreValidationService);
      expect(core.config).toMatchObject({
        SHACL_INCREMENTAL_VALIDATION: incremental,
        SHACL_MAX_PATH_EDGES: LIMIT,
      });
    });
    beforeEach(async () => {
      await resetOneDbTestData(db);
    });
    afterAll(async () => {
      await app?.close();
      delete process.env.SHACL_MAX_PATH_EDGES;
      delete process.env.SHACL_INCREMENTAL_VALIDATION;
    });

    const post = (url: string, payload?: object) =>
      app.inject({ method: 'POST', url, ...(payload ? { payload } : {}) });
    const batch = (items: object[]) => post('/triples/batch', { mode: 'all-or-nothing', items });
    const count = async () =>
      Number(
        (await db.query<{ count: string }>('SELECT count(*)::text AS count FROM "Triples"'))
          .rows[0]!.count,
      );
    const expectLimit = (response: Awaited<ReturnType<typeof post>>, what: string) => {
      expect(response.statusCode, `${what}: ${response.body}`).toBe(503);
      expect(response.json(), what).toMatchObject({
        code: 'ValidationWorkLimit',
        message: 'SHACL path edge limit exceeded',
        retryable: false,
      });
    };

    it('refuses a write, a dry run and an audit whose paths follow more edges than the bound', async () => {
      expect((await batch([...SHAPE, ...values(0, 150)])).statusCode).toBe(201);
      // The later writes validate only ex:n0 in the incremental mode.
      const capabilities = await app.inject({ method: 'GET', url: '/validation/capabilities' });
      expect(capabilities.json().storedShapes).toEqual(
        incremental
          ? { validation: 'incremental' }
          : { validation: 'full', reason: 'incremental validation is off' },
      );
      // 60 more values would give ex:n0 210, which incremental validation reads as well.
      expectLimit(await batch(values(150, 60)), 'a write');
      expectLimit(
        await post('/triples/transaction', {
          deleteTripleIds: [],
          insert: values(150, 60),
          dryRun: true,
        }),
        'a dry run',
      );
      expect(await count()).toBe(155);
      // Within the bound, a write goes on.
      expect((await batch(values(150, 40))).statusCode).toBe(201);
      expect((await post('/triples', t(`${EX}x`, `${EX}q`, `${EX}y`))).statusCode).toBe(201);

      // A store above the bound, written under a higher one, gives the audit no verdict.
      const config = core.config as { SHACL_MAX_PATH_EDGES: number };
      config.SHACL_MAX_PATH_EDGES = 1000;
      try {
        expect((await batch(values(190, 20))).statusCode).toBe(201);
      } finally {
        config.SHACL_MAX_PATH_EDGES = LIMIT;
      }
      expectLimit(await post('/validation/dataset'), 'the audit');
      expect(await count()).toBe(216);
    });
  },
);
