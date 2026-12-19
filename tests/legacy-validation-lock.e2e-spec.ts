import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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

const EX = 'https://legacy-lock.e2e/';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const iri = (value: string) => ({ term: `<${value}>` });
const LOCK_TIMEOUT_MS = 1500;

// The legacy subject routes read the whole store and validated it without the validation lock, so a
// write could wait behind them in the validator's queue without a limit (#165). They now hold the lock
// for their validation, as the audit does, and a write waits for it at most DB_LOCK_TIMEOUT_MS.
describe('The legacy subject routes and the validation lock', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let core: CoreValidationService;
  let subjectId: string;

  beforeAll(async () => {
    configureOneDbTestEnv();
    process.env.DB_LOCK_TIMEOUT_MS = String(LOCK_TIMEOUT_MS);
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
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
    const created = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: { subject: iri(`${EX}s`), predicate: iri(RDF_TYPE), object: iri(`${EX}C`) },
    });
    expect(created.statusCode, created.body).toBe(201);
    subjectId = created.json().subjectValueListId;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await app?.close();
    delete process.env.DB_LOCK_TIMEOUT_MS;
  });

  const write = (index: number) =>
    app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: iri(`${EX}w${index}`),
        predicate: iri(`${EX}p`),
        object: { term: '"o"' },
      },
    });
  const shape = {
    shape: { id: `${EX}S`, targetClass: `${EX}C`, properties: [{ path: `${EX}p`, minCount: 0 }] },
  };

  // The validation stands for one that runs up to SHACL_AUDIT_TIMEOUT_MS, five minutes by default.
  it.each([
    ['explicit', 'explicit' as const, () => `/validation/subjects/${subjectId}`, shape],
    [
      'resolved',
      'resolved' as const,
      () => `/validation/subjects/${subjectId}/resolved`,
      undefined,
    ],
  ])(
    'makes a write wait for the %s route at most DB_LOCK_TIMEOUT_MS, then answer 503 LockTimeout',
    async (_route, method, url, payload) => {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let started!: () => void;
      const validating = new Promise<void>((resolve) => (started = resolve));
      const original = core[method].bind(core) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(core, method).mockImplementation((async (...args: unknown[]) => {
        started();
        await released;
        return original(...args);
      }) as never);

      const legacy = app.inject({ method: 'POST', url: url(), ...(payload ? { payload } : {}) });
      try {
        await validating;
        const startedAt = Date.now();
        const blocked = await write(1);
        const waited = Date.now() - startedAt;
        expect(blocked.statusCode, blocked.body).toBe(503);
        expect(blocked.json()).toMatchObject({ code: 'LockTimeout', retryable: true });
        expect(waited).toBeGreaterThanOrEqual(LOCK_TIMEOUT_MS - 100);
        expect(waited).toBeLessThan(LOCK_TIMEOUT_MS + 1000);
      } finally {
        // Also when an assertion fails, so that the lock does not stay held for the next test.
        release();
      }
      expect((await legacy).statusCode).toBe(200);
      expect((await write(2)).statusCode).toBe(201);
    },
  );

  // Another holder of the lock, here an audit of the whole store, as a write or a dry run would be.
  it.each([
    ['explicit', () => `/validation/subjects/${subjectId}`, shape],
    ['resolved', () => `/validation/subjects/${subjectId}/resolved`, undefined],
  ])(
    'makes the %s route wait for another holder of the lock at most DB_LOCK_TIMEOUT_MS, and answer once it is free',
    async (_route, url, payload) => {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const holding = new Promise<void>((resolve) => (locked = resolve));
      const audit = core.underValidationLock(async () => {
        locked();
        await released;
      });
      try {
        await holding;
        const startedAt = Date.now();
        const response = await app.inject({
          method: 'POST',
          url: url(),
          ...(payload ? { payload } : {}),
        });
        const waited = Date.now() - startedAt;
        expect(response.statusCode, response.body).toBe(503);
        expect(response.json()).toMatchObject({ code: 'LockTimeout', retryable: true });
        expect(waited).toBeGreaterThanOrEqual(LOCK_TIMEOUT_MS - 100);
        expect(waited).toBeLessThan(LOCK_TIMEOUT_MS + 1000);
      } finally {
        release();
        await audit;
      }
      const free = await app.inject({
        method: 'POST',
        url: url(),
        ...(payload ? { payload } : {}),
      });
      expect(free.statusCode, free.body).toBe(200);
    },
  );

  it('answers 404 for an unknown subject at once, also while the lock is held', async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const audit = core.underValidationLock(async () => {
      locked();
      await released;
    });
    try {
      await holding;
      for (const url of [
        '/validation/subjects/999999999',
        '/validation/subjects/999999999/resolved',
      ]) {
        const startedAt = Date.now();
        const response = await app.inject({
          method: 'POST',
          url,
          ...(url.endsWith('resolved') ? {} : { payload: shape }),
        });
        expect(response.statusCode, `${url}: ${response.body}`).toBe(404);
        expect(Date.now() - startedAt).toBeLessThan(LOCK_TIMEOUT_MS / 2);
      }
    } finally {
      release();
      await audit;
    }
  });
});
