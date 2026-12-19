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

const EX = 'https://core-rules.e2e/';
const iri = (value: string) => ({ term: `<${value}>` });
const t = (subject: string, predicate: string, object: { term: string }) => ({
  subject: iri(subject),
  predicate: iri(predicate),
  object,
});

// Rules of the routes that a one-line change could remove with every test green (#135). The page boundary
// of the subject search is in triples-api.e2e-spec.ts.
describe('Core rules of the write and read routes', () => {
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

  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
  const get = (url: string) => app.inject({ method: 'GET', url });
  const store = async (items: object[]): Promise<Array<{ tripleId: string }>> => {
    const response = await post('/triples/batch', { mode: 'all-or-nothing', items });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().items.map((item: { triple: { tripleId: string } }) => item.triple);
  };
  const tripleIds = async () =>
    (
      await db.query<{ id: string }>('SELECT "id"::text AS "id" FROM "Triples" ORDER BY "id"')
    ).rows.map((row) => row.id);

  describe('a commit of POST /triples/transaction', () => {
    it('answers 400 without expectedStateHash and writes nothing', async () => {
      const [old] = await store([t(`${EX}a`, `${EX}p`, { term: '"old"' })]);
      const change = {
        deleteTripleIds: [old!.tripleId],
        insert: [t(`${EX}a`, `${EX}p`, { term: '"new"' })],
      };
      // dryRun is false unless the request says otherwise.
      for (const request of [{ ...change, dryRun: false }, change]) {
        const response = await post('/triples/transaction', request);
        expect(response.statusCode, response.body).toBe(400);
        expect(response.json().message).toBe(
          'expectedStateHash is required; obtain it with dryRun first',
        );
      }
      expect(await tripleIds()).toEqual([old!.tripleId]);

      const preview = await post('/triples/transaction', { ...change, dryRun: true });
      expect(
        (
          await post('/triples/transaction', {
            ...change,
            dryRun: false,
            expectedStateHash: preview.json().expectedStateHash,
          })
        ).statusCode,
      ).toBe(200);
      expect(await tripleIds()).not.toContain(old!.tripleId);
    });
  });

  describe('a page with exactly limit items', () => {
    const objects = (count: number) =>
      Array.from({ length: count }, (_, index) => t(`${EX}s${index}`, `${EX}p`, { term: '"o"' }));

    it('of GET /triples is the last one, and one item more gives a next page', async () => {
      const stored = await store(objects(3));
      const exact = await get('/triples?limit=3');
      expect(exact.json().items.map((item: { tripleId: string }) => item.tripleId)).toEqual(
        stored.map((triple) => triple.tripleId),
      );
      expect(exact.json()).not.toHaveProperty('nextCursor');

      const first = (await get('/triples?limit=2')).json();
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).toBe(stored[1]!.tripleId);
      // The page after the cursor has fewer items than the limit, then exactly as many.
      for (const limit of [2, 1]) {
        const last = (await get(`/triples?limit=${limit}&cursor=${first.nextCursor}`)).json();
        expect(
          last.items.map((item: { tripleId: string }) => item.tripleId),
          `limit ${limit}`,
        ).toEqual([stored[2]!.tripleId]);
        expect(last, `limit ${limit}`).not.toHaveProperty('nextCursor');
      }
    });
  });
});
