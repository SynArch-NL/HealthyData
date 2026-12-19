import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { bearer, configureTestAuthEnv, TEST_CLIENT } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const SH = 'http://www.w3.org/ns/shacl#';
const ex = 'https://report.e2e/';
const iri = (value: string) => ({ term: '<' + value + '>' });
const t = (s: string, p: string, o: string) => ({
  subject: iri(s),
  predicate: iri(p),
  object: iri(o),
});

// The report of every route through HTTP, with SHACL_MAX_REPORT_RESULTS at 2 (#129).
describe.each([
  ['full', 'false'],
  ['incremental', 'true'],
])('The validation report over HTTP (%s validation)', (_mode, incremental) => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  const post = (url: string, payload?: object) =>
    app.inject({
      method: 'POST',
      url,
      headers: { authorization: bearer(TEST_CLIENT) },
      ...(payload ? { payload } : {}),
    });

  beforeAll(async () => {
    configureOneDbTestEnv();
    configureTestAuthEnv();
    process.env.SHACL_INCREMENTAL_VALIDATION = incremental;
    process.env.SHACL_MAX_REPORT_RESULTS = '2';
    await ensureOneDbTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = module.get(DatabaseService);
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
    // Every Record needs an ex:name.
    const shape = [
      t(ex + 'S', RDF + 'type', SH + 'NodeShape'),
      t(ex + 'S', SH + 'targetClass', ex + 'Record'),
      t(ex + 'S', SH + 'property', ex + 'S-name'),
      t(ex + 'S-name', SH + 'path', ex + 'name'),
      { subject: iri(ex + 'S-name'), predicate: iri(SH + 'minCount'), object: { term: '1' } },
    ];
    expect(
      (await post('/triples/batch', { mode: 'all-or-nothing', items: shape })).statusCode,
    ).toBe(201);
  });
  afterAll(async () => {
    await app?.close();
    delete process.env.SHACL_INCREMENTAL_VALIDATION;
    delete process.env.SHACL_MAX_REPORT_RESULTS;
  });

  const records = (n: number) =>
    Array.from({ length: n }, (_, i) => t(`${ex}r${i}`, RDF + 'type', ex + 'Record'));

  it('cuts the 400 of a write and marks it truncated, in the order of the focus nodes', async () => {
    const response = await post('/triples/batch', { mode: 'all-or-nothing', items: records(3) });
    expect(response.statusCode).toBe(400);
    const body = response.json();
    expect(body).toMatchObject({
      message: 'SHACL validation failed',
      truncated: true,
      appliedShapeIds: [ex + 'S'],
    });
    expect(body.errors.map((error: { focusNode: string }) => error.focusNode)).toEqual([
      `${ex}r0`,
      `${ex}r1`,
    ]);
  });

  it('cuts the report of a dry run and marks it truncated', async () => {
    const response = await post('/triples/transaction', {
      deleteTripleIds: [],
      insert: records(3),
      dryRun: true,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().validation).toMatchObject({
      valid: false,
      conforms: false,
      truncated: true,
    });
    expect(response.json().validation.errors).toHaveLength(2);
  });

  it('gives a violating item of a best-effort batch its report, as a whole write gets it', async () => {
    const response = await post('/triples/batch', { mode: 'best-effort', items: records(1) });
    expect(response.statusCode).toBe(201);
    expect(response.json().items[0]).toMatchObject({
      success: false,
      error: {
        statusCode: 400,
        message: 'SHACL validation failed',
        appliedShapeIds: [ex + 'S'],
        errors: [expect.objectContaining({ code: 'MinCountViolation', focusNode: `${ex}r0` })],
      },
    });
  });

  it('gives the audit the report contract', async () => {
    const response = await post('/validation/dataset');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      valid: true,
      conforms: true,
      errors: [],
      warnings: [],
      appliedShapeIds: [],
    });
  });
});
