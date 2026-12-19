import { Test } from '@nestjs/testing';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { createHttpAdapter } from '../src/http-adapter';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

// #151: the maxima of a request are settings. Small ones here, so that each route is tested at its
// maximum and one above it.
const BOUNDS = {
  TRIPLE_BATCH_MAX_ITEMS: '3',
  TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS: '2',
  TRIPLE_TRANSACTION_MAX_INSERTS: '3',
  TRIPLE_TRANSACTION_MAX_DELETES: '2',
  TRIPLE_QUERY_MAX_OFFSET: '5',
  TRIPLE_SUBJECT_PAGE_SIZE: '2',
  VALIDATION_SHAPE_MAX_PROPERTIES: '2',
  VALIDATION_SHAPE_MAX_IN_VALUES: '3',
};

const SUBJECT = 'https://example.org/Bounds/1';
const triple = (index: number, subject = SUBJECT) => ({
  subject: { type: 'uri', value: subject },
  predicate: { type: 'uri', value: 'https://example.org/bounds/value' },
  object: { type: 'integer', value: String(index) },
});
const triples = (count: number) => Array.from({ length: count }, (_, index) => triple(index));

describe('request bounds', () => {
  let app!: NestFastifyApplication;
  let databaseService!: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    Object.assign(process.env, BOUNDS);
    await ensureOneDbTestDatabase();

    const testingModule = await Test.createTestingModule({
      imports: [AppModule.forRoot()],
    }).compile();
    app = testingModule.createNestApplication<NestFastifyApplication>(
      createHttpAdapter({ HTTP_BODY_LIMIT_BYTES: 8 * 1024 * 1024 }),
    );
    configureHttpApp(app, { enableSwagger: false });
    authenticateAsTestClient(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    databaseService = testingModule.get(DatabaseService);
    await ensureOneDbTestSchema(databaseService);
  });

  beforeEach(async () => {
    await resetOneDbTestData(databaseService);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    for (const name of Object.keys(BOUNDS)) {
      delete process.env[name];
    }
  });

  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
  const get = (url: string) => app.inject({ method: 'GET', url });
  const expectRefused = (response: Awaited<ReturnType<typeof post>>, message: string): void => {
    expect(response.statusCode).toBe(400);
    expect(response.json<{ message: string }>().message).toBe(message);
  };

  it('takes a batch up to TRIPLE_BATCH_MAX_ITEMS items and refuses one more', async () => {
    expect((await post('/triples/batch', { items: triples(3) })).statusCode).toBe(201);
    expectRefused(
      await post('/triples/batch', { items: triples(4) }),
      'items must contain at most 3 items',
    );
  });

  it('takes a best-effort batch up to TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS items', async () => {
    const response = await post('/triples/batch', { mode: 'best-effort', items: triples(2) });
    expect(response.statusCode).toBe(201);
    expectRefused(
      await post('/triples/batch', { mode: 'best-effort', items: triples(3) }),
      'items must contain at most 2 items in a best-effort batch, which validates each item on its own',
    );
  });

  it('takes a transaction up to its maxima of inserts and deletions', async () => {
    const created = await post('/triples/batch', { items: triples(3) });
    const ids = created
      .json<{ items: { triple: { tripleId: string } }[] }>()
      .items.map((item) => item.triple.tripleId);
    const transaction = (deleteTripleIds: string[], insert: unknown[]) =>
      post('/triples/transaction', { deleteTripleIds, insert, dryRun: true });

    expect((await transaction(ids.slice(0, 2), triples(3))).statusCode).toBe(200);
    expectRefused(
      await transaction(ids.slice(0, 2), triples(4)),
      'insert must contain at most 3 triples',
    );
    expectRefused(await transaction(ids, []), 'deleteTripleIds must contain at most 2 IDs');
  });

  it('takes an offset up to TRIPLE_QUERY_MAX_OFFSET and points deeper pages to the cursor', async () => {
    expect((await get('/triples?offset=5')).statusCode).toBe(200);
    expectRefused(
      await get('/triples?offset=6'),
      'offset must be an integer between 0 and 5; page deeper with cursor',
    );
  });

  it('pages the subject reads by TRIPLE_SUBJECT_PAGE_SIZE triples with nextCursor', async () => {
    // Five triples of one subject are three pages, the middle one full; two of another are one page.
    const OTHER = 'https://example.org/Bounds/2';
    await post('/triples/batch', { items: triples(3) });
    await post('/triples/batch', { items: [triple(3), triple(4)] });
    await post('/triples/batch', { items: [triple(7, OTHER), triple(8, OTHER)] });
    type Ids = { items: { subjectValueListId: string; predicateValueListId: string }[] };
    const idsOf = async (subject: string) =>
      (
        await get(`/triples?subjectType=uri&subjectValue=${encodeURIComponent(subject)}&limit=1`)
      ).json<Ids>().items[0]!;
    const routes = ({ subjectValueListId, predicateValueListId }: Ids['items'][number]) => [
      `/triples/subjects/${subjectValueListId}`,
      `/triples/subjects/${subjectValueListId}/predicates/${predicateValueListId}`,
    ];
    type Page = { items: { object: { rawValue: string } }[]; limit: number; nextCursor?: string };
    const values = (page: Page) => page.items.map((item) => item.object.rawValue);

    for (const route of routes(await idsOf(SUBJECT))) {
      const first = (await get(route)).json<Page>();
      expect(values(first)).toEqual(['0', '1']);
      expect(first.limit).toBe(2);
      expect(first.nextCursor).toEqual(expect.any(String));

      const middle = (await get(`${route}?cursor=${first.nextCursor}`)).json<Page>();
      expect(values(middle)).toEqual(['2', '3']);
      expect(middle.nextCursor).toEqual(expect.any(String));

      const last = (await get(`${route}?cursor=${middle.nextCursor}`)).json<Page>();
      expect(values(last)).toEqual(['4']);
      expect(last).not.toHaveProperty('nextCursor');

      expect((await get(`${route}?cursor=abc`)).statusCode).toBe(400);
    }
    // A subject of exactly one page has no nextCursor, which would lead to an empty page.
    for (const route of routes(await idsOf(OTHER))) {
      const only = (await get(route)).json<Page>();
      expect(values(only)).toEqual(['7', '8']);
      expect(only).not.toHaveProperty('nextCursor');
    }
  });

  it('takes a JSON shape up to its maxima of properties and in values', async () => {
    await post('/triples', triple(1));
    const subjectId = (
      await get(`/triples?subjectType=uri&subjectValue=${encodeURIComponent(SUBJECT)}&limit=1`)
    ).json<{ items: { subjectValueListId: string }[] }>().items[0]!.subjectValueListId;
    const property = (values: number) => ({
      path: 'https://example.org/bounds/value',
      in: Array.from({ length: values }, (_, index) => ({ type: 'integer', value: String(index) })),
    });
    const validate = (properties: unknown[]) =>
      post(`/validation/subjects/${subjectId}`, {
        shape: {
          id: 'https://example.org/shapes/Bounds',
          targetClass: 'https://example.org/Bounds',
          properties,
        },
      });

    expect((await validate([property(2), property(1)])).statusCode).toBe(200);
    expectRefused(
      await validate([property(1), property(1), property(1)]),
      'shape.properties must contain at most 2 properties',
    );
    expectRefused(
      await validate([property(2), property(2)]),
      'shape.properties must contain at most 3 in values together',
    );
  });
});
