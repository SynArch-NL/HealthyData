import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { beforeAll, afterAll, beforeEach, describe, it, expect, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { CoreDatasetRepository } from '../src/validation/shacl/core-dataset';
import { APP_CONFIG } from '../src/config/config.constants';
import type { AppConfig } from '../src/config/env.schema';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const iri = (value: string) => ({ term: '<' + value + '>' });
const t = (s: string, p: string, o: string, literal = false) => ({
  subject: iri(s),
  predicate: iri(p),
  object: literal ? { term: JSON.stringify(o) } : iri(o),
});
const base = 'https://transaction.test/',
  SH = 'http://www.w3.org/ns/shacl#',
  RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
describe('Core validation and atomic triple transactions', () => {
  let app: NestFastifyApplication, db: DatabaseService, config: AppConfig;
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
    config = module.get(APP_CONFIG);
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
  });
  const batch = async (items: unknown[], mode = 'all-or-nothing') =>
    app.inject({ method: 'POST', url: '/triples/batch', payload: { mode, items } });
  const mutate = async (body: object) =>
    app.inject({ method: 'POST', url: '/triples/transaction', payload: body });
  async function maxOne() {
    expect(
      (
        await batch([
          t(base + 'S', RDF + 'type', SH + 'NodeShape'),
          t(base + 'S', SH + 'targetNode', base + 'a'),
          t(base + 'S', SH + 'property', base + 'P'),
          t(base + 'P', SH + 'path', base + 'value'),
          { ...t(base + 'P', SH + 'maxCount', '1', true), object: { term: '1' } },
        ])
      ).statusCode,
    ).toBe(201);
  }
  it('requires client credentials; the removed x-triple-mutation-token alone answers 401', async () => {
    const anonymous = (headers: Record<string, string> = {}) =>
      app.inject({
        method: 'POST',
        url: '/triples/transaction',
        headers: { authorization: '', ...headers },
        payload: { deleteTripleIds: [], insert: [], dryRun: true },
      });
    expect((await anonymous()).statusCode).toBe(401);
    const token = await anonymous({ 'x-triple-mutation-token': 'test-mutation-token' });
    expect(token.statusCode).toBe(401);
    expect(token.headers['www-authenticate']).toBe('Bearer');
    expect(token.json()).toMatchObject({ statusCode: 401, message: 'Authentication required' });
    expect((await mutate({ deleteTripleIds: [], insert: [], dryRun: true })).statusCode).toBe(200);
  });
  it('previews without writing, replaces exact triples and rejects stale hashes', async () => {
    await maxOne();
    const old = (await batch([t(base + 'a', base + 'value', 'old', true)])).json().items[0].triple
      .tripleId;
    const request = {
      deleteTripleIds: [old],
      insert: [t(base + 'a', base + 'value', 'new', true)],
    };
    const preview = await mutate({ ...request, dryRun: true });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().validation.valid).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/triples/' + old })).statusCode).toBe(200);
    expect(
      (await mutate({ ...request, dryRun: false, expectedStateHash: '0'.repeat(64) })).statusCode,
    ).toBe(409);
    const result = await mutate({
      ...request,
      dryRun: false,
      expectedStateHash: preview.json().expectedStateHash,
    });
    expect(result.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/triples/' + old })).statusCode).toBe(404);
    expect(
      (
        await mutate({
          ...request,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(409);
  });
  // Full validation, the default, reads the whole dataset to validate, and incremental validation
  // does not read it; the transaction itself reads only the deleted triples and the touched
  // subjects' graphs (#143).
  it('reads the whole dataset once for a dry run and once for a commit, in full validation', async () => {
    const reads = config.SHACL_INCREMENTAL_VALIDATION ? 0 : 1;
    await maxOne();
    const old = (await batch([t(base + 'a', base + 'value', 'old', true)])).json().items[0].triple
      .tripleId;
    const request = {
      deleteTripleIds: [old],
      insert: [t(base + 'a', base + 'value', 'new', true)],
    };
    const read = vi.spyOn(CoreDatasetRepository.prototype, 'read');
    try {
      const preview = await mutate({ ...request, dryRun: true });
      expect(preview.statusCode).toBe(200);
      expect(read).toHaveBeenCalledTimes(reads);
      read.mockClear();
      const commit = await mutate({
        ...request,
        dryRun: false,
        expectedStateHash: preview.json().expectedStateHash,
      });
      expect(commit.statusCode).toBe(200);
      expect(read).toHaveBeenCalledTimes(reads);
    } finally {
      read.mockRestore();
    }
  });
  it('writes a triple that a commit sends twice once', async () => {
    const twice = [
      t(base + 'b', base + 'value', 'x', true),
      t(base + 'b', base + 'value', 'x', true),
    ];
    const preview = await mutate({ deleteTripleIds: [], insert: twice, dryRun: true });
    expect(preview.statusCode).toBe(200);
    const commit = await mutate({
      deleteTripleIds: [],
      insert: twice,
      dryRun: false,
      expectedStateHash: preview.json().expectedStateHash,
    });
    expect(commit.statusCode).toBe(200);
    expect(commit.json()).toMatchObject({ insertedCount: 2, validation: { valid: true } });
    const stored = await db.query('SELECT count(*)::int AS "count" FROM "Triples"');
    expect(stored.rows).toEqual([{ count: 1 }]);
  });
  it('rejects invalid candidates and rolls back all-or-nothing writes', async () => {
    await maxOne();
    const request = {
      deleteTripleIds: [],
      insert: [
        t(base + 'a', base + 'value', 'first', true),
        t(base + 'a', base + 'value', 'second', true),
      ],
    };
    // 'first' alone would conform, so a valid store does not show that nothing of a refused write stayed.
    const count = async () =>
      (await db.query<{ count: string }>('SELECT count(*) AS "count" FROM "Triples"')).rows[0]!
        .count;
    const before = await count();
    const preview = await mutate({ ...request, dryRun: true });
    expect(preview.json().validation.valid).toBe(false);
    expect(
      (
        await mutate({
          ...request,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(400);
    expect(await count()).toBe(before);
    expect((await batch(request.insert)).statusCode).toBe(400);
    expect(await count()).toBe(before);
    const audit = await app.inject({ method: 'POST', url: '/validation/dataset' });
    expect(audit.json().valid).toBe(true);
  });
  it('serializes concurrent writes and validates each best-effort item', async () => {
    await maxOne();
    const responses = await Promise.all([
      batch([t(base + 'a', base + 'value', 'first', true)]),
      batch([t(base + 'a', base + 'value', 'second', true)]),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 400]);
    const result = await batch(
      [t(base + 'a', base + 'value', 'third', true), t(base + 'b', base + 'value', 'free', true)],
      'best-effort',
    );
    expect(result.json()).toMatchObject({ succeeded: 1, failed: 1 });
  });
  it('detects indirect effects and malformed schema edits before commit', async () => {
    const items = [
      t(base + 'S', RDF + 'type', SH + 'NodeShape'),
      t(base + 'S', SH + 'targetObjectsOf', base + 'link'),
      t(base + 'S', SH + 'class', base + 'Person'),
    ];
    expect((await batch(items)).statusCode).toBe(201);
    expect((await batch([t(base + 'source', base + 'link', base + 'missing')])).statusCode).toBe(
      400,
    );
    expect(
      (
        await batch([
          t(base + 'source', base + 'link', base + 'person'),
          t(base + 'person', RDF + 'type', base + 'Person'),
        ])
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await batch([
          t(base + 'Bad', RDF + 'type', SH + 'NodeShape'),
          t(base + 'Bad', SH + 'or', base + 'not-list'),
        ])
      ).statusCode,
    ).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json().valid).toBe(
      true,
    );
  });
});
