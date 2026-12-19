import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { CoreValidationService } from '../src/validation/shacl/core-validation.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const EX = 'https://triple-limit.e2e/';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const LIMIT = 4;
const iri = (value: string) => ({ term: `<${value}>` });
const person = (index: number) => ({
  subject: iri(`${EX}person/${index}`),
  predicate: iri(RDF_TYPE),
  object: iri(`${EX}Person`),
});
const people = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => person(from + index));

// SHACL_MAX_DATA_TRIPLES with full validation (#135); tests/core-incremental-limit.e2e-spec.ts has it with
// incremental validation. A full read asks PostgreSQL for one triple more than the limit, so without its
// check a dry run that deletes and the explicit route would judge the first triples of a larger store as if
// they were all of it. The validator's own count stops the other routes.
describe('The triple limit of a full read of the dataset', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let core: CoreValidationService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    process.env.SHACL_MAX_DATA_TRIPLES = String(LIMIT);
    await ensureOneDbTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    authenticateAsTestClient(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = module.get(DatabaseService);
    core = module.get(CoreValidationService);
    await ensureOneDbTestSchema(db);
    expect(core.config).toMatchObject({
      SHACL_INCREMENTAL_VALIDATION: false,
      SHACL_MAX_DATA_TRIPLES: LIMIT,
    });
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
    delete process.env.SHACL_MAX_DATA_TRIPLES;
  });

  const post = (url: string, payload?: object) =>
    app.inject({ method: 'POST', url, ...(payload ? { payload } : {}) });
  const batch = (items: object[]) => post('/triples/batch', { mode: 'all-or-nothing', items });
  const count = async () =>
    Number(
      (await db.query<{ count: string }>('SELECT count(*)::text AS count FROM "Triples"')).rows[0]!
        .count,
    );
  const expectLimit = (response: Awaited<ReturnType<typeof post>>, what: string) => {
    expect(response.statusCode, `${what}: ${response.body}`).toBe(503);
    expect(response.json(), what).toMatchObject({
      code: 'ValidationResourceLimit',
      message: 'SHACL dataset triple limit exceeded',
      retryable: false,
    });
  };

  it('accepts writes up to the limit and refuses the one above it', async () => {
    expect((await batch(people(LIMIT))).statusCode).toBe(201);
    expect((await post('/validation/dataset')).json()).toMatchObject({ valid: true });
    expectLimit(await batch([person(LIMIT)]), 'a batch');
    expectLimit(await post('/triples', person(LIMIT)), 'a single triple');
    expectLimit(
      await post('/triples/transaction', {
        deleteTripleIds: [],
        insert: [person(LIMIT)],
        dryRun: true,
      }),
      'a dry run',
    );
    expect(await count()).toBe(LIMIT);
  });

  // A store can be above the limit: the limit was lowered, or the triples came from a backup.
  it('gives no verdict on a part of a store above the limit', async () => {
    const config = core.config as { SHACL_MAX_DATA_TRIPLES: number };
    config.SHACL_MAX_DATA_TRIPLES = 100;
    let created: Array<{ triple: { tripleId: string; subjectValueListId: string } }>;
    try {
      const response = await batch(people(LIMIT + 3));
      expect(response.statusCode, response.body).toBe(201);
      created = response.json().items;
    } finally {
      config.SHACL_MAX_DATA_TRIPLES = LIMIT;
    }

    expectLimit(await post('/validation/dataset'), 'the audit');
    // Its triples are beyond the first read, so on a part of the store it would have no class.
    const last = created.at(-1)!.triple.subjectValueListId;
    expectLimit(
      await post(`/validation/subjects/${last}`, {
        shape: { id: `${EX}S`, targetClass: `${EX}Person`, properties: [] },
      }),
      'the explicit route',
    );
    expectLimit(await post(`/validation/subjects/${last}/resolved`), 'the resolved route');
    // The first read without its deleted triple would be within the limit.
    expectLimit(
      await post('/triples/transaction', {
        deleteTripleIds: [created[0]!.triple.tripleId],
        insert: [],
        dryRun: true,
      }),
      'a dry run that deletes',
    );
    expect(await count()).toBe(LIMIT + 3);
  });
});
