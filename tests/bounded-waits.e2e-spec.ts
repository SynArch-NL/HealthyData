import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { parseEnv } from '../src/config/env.schema';
import { validationLock } from '../src/validation/shacl/core-dataset';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const iri = (value: string) => ({ term: '<' + value + '>' });
const triple = (index: number) => ({
  subject: iri(`https://waits.e2e/s${index}`),
  predicate: iri('https://waits.e2e/p'),
  object: { term: JSON.stringify(`value ${index}`) },
});
const POOL_MAX = 3;
const LOCK_TIMEOUT_MS = 1500;

// The steps of #120: while the validation lock is held, more writers than the pool has connections
// must not hold up reads and /health, and each of them answers 503 LockTimeout within the limit.
describe('Reads and /health while writers wait for the validation lock', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let admin: DatabaseService;
  const timed = async (method: 'GET' | 'POST', url: string, payload?: object) => {
    const startedAt = Date.now();
    const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    return { response, ms: Date.now() - startedAt };
  };

  beforeAll(async () => {
    configureOneDbTestEnv();
    process.env.DB_POOL_MAX = String(POOL_MAX);
    process.env.DB_LOCK_TIMEOUT_MS = String(LOCK_TIMEOUT_MS);
    await ensureOneDbTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    authenticateAsTestClient(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = module.get(DatabaseService);
    admin = new DatabaseService(parseEnv(process.env));
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
    await admin?.onModuleDestroy();
    delete process.env.DB_POOL_MAX;
    delete process.env.DB_LOCK_TIMEOUT_MS;
  });

  it('answers reads and /health at once, and every waiting writer 503 LockTimeout, retryable', async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    // Stands for a long validation or an audit in another session.
    const holding = admin.transaction(async (executor) => {
      await executor.query(validationLock);
      locked();
      await released;
    });
    await lockTaken;

    const startedAt = Date.now();
    const writers = Array.from({ length: POOL_MAX + 2 }, (_, index) =>
      timed('POST', '/triples', triple(index)),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));

    for (const url of ['/health', '/triples']) {
      const { response, ms } = await timed('GET', url);
      expect(response.statusCode).toBe(200);
      expect(ms).toBeLessThan(1000);
    }

    for (const { response } of await Promise.all(writers)) {
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({
        statusCode: 503,
        code: 'LockTimeout',
        retryable: true,
      });
    }
    expect(Date.now() - startedAt).toBeLessThan(LOCK_TIMEOUT_MS + 1500);

    // An audit waits for the same lock, within the same limit, without a pooled connection.
    const audit = await timed('POST', '/validation/dataset');
    expect(audit.response.statusCode).toBe(503);
    expect(audit.response.json()).toMatchObject({ code: 'LockTimeout', retryable: true });
    expect(audit.ms).toBeLessThan(LOCK_TIMEOUT_MS + 1000);

    release();
    await holding;
    expect((await timed('POST', '/triples', triple(99))).response.statusCode).toBe(201);
  });
});
