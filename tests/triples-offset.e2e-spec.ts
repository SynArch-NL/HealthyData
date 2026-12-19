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

const EX = 'https://triples-offset.test/';

// An offset beyond what PostgreSQL and JavaScript take reached PostgreSQL and answered 500 (#173).
describe('The offset of GET /triples and the limit of the subject search', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    // The largest bound that TRIPLE_QUERY_MAX_OFFSET takes (its default: request-bounds tests).
    process.env.TRIPLE_QUERY_MAX_OFFSET = String(Number.MAX_SAFE_INTEGER);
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
    delete process.env.TRIPLE_QUERY_MAX_OFFSET;
  });

  const list = (query: string) => app.inject({ method: 'GET', url: `/triples?${query}` });
  const search = (limit: unknown) =>
    app.inject({
      method: 'POST',
      url: '/triples/subjects/search',
      payload: {
        patterns: [{ predicate: { term: `<${EX}p>` }, objects: [{ term: '"o"' }] }],
        ...(limit === undefined ? {} : { limit }),
      },
    });

  it.each([
    [
      "above PostgreSQL's bigint (the steps of the issue)",
      '9223372036854775808',
      `offset must not be greater than ${Number.MAX_SAFE_INTEGER}`,
    ],
    [
      'one above the largest safe integer',
      '9007199254740992',
      `offset must not be greater than ${Number.MAX_SAFE_INTEGER}`,
    ],
    // Not decimal digits (#187): refused as no integer, whatever its size.
    ['in exponent notation (the steps of the issue)', '1e21', 'offset must be an integer number'],
    ['a decimal above it', '9007199254740993.5', 'offset must be an integer number'],
  ])('answers 400 naming offset for an offset %s', async (_case, offset, message) => {
    const response = await list(`offset=${offset}`);
    expect(response.statusCode, response.body).toBe(400);
    // The DTO refuses it; the request mapper's check is the second line (tests/triples.request-mapper.spec.ts).
    expect(response.json().message).toContain(message);
  });

  // Number() took 0x10 as 16, 1e3 as 1000 and a fraction as its rounded value, so a client got a page
  // for a value it did not write (#187). Only decimal digits are a limit or an offset.
  it.each([
    ['hexadecimal', '0x10'],
    ['binary', '0b11'],
    ['in exponent notation', '1e3'],
    ['with spaces around it', '%205%20'],
    ['with a plus sign', '%2B5'],
    ['a fraction', '1.0000000000000001'],
    ['a decimal just above the bound', '9007199254740991.4'],
    ['empty', ''],
  ])('answers 400 naming the parameter for a limit or offset that is %s', async (_case, value) => {
    for (const name of ['limit', 'offset']) {
      const response = await list(`${name}=${value}`);
      expect(response.statusCode, `${name}=${value}: ${response.body}`).toBe(400);
      expect(response.json().message).toContain(`${name} must be an integer number`);
    }
  });

  // The body limit of the subject search took what Number() takes: "0x10" as 16, true as 1 (#193).
  it.each([
    ['hexadecimal (the steps of the issue)', '0x10'],
    ['true (the steps of the issue)', true],
    ['in exponent notation', '1e3'],
    ['with spaces around it', ' 5 '],
    ['with a plus sign', '+5'],
    ['a fraction', 1.5],
  ])('answers 400 naming limit for a subject search limit that is %s', async (_case, limit) => {
    const response = await search(limit);
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().message).toContain('limit must be an integer number');
  });

  it('pages the subject search as before with an integer, decimal digits or no limit', async () => {
    const triples = ['a', 'b'].map((name) => ({
      subject: { term: `<${EX}${name}>` },
      predicate: { term: `<${EX}p>` },
      object: { term: '"o"' },
    }));
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/triples/batch',
          payload: { mode: 'all-or-nothing', items: triples },
        })
      ).statusCode,
    ).toBe(201);
    for (const [limit, size] of [
      [1, 1],
      ['01', 1],
      [undefined, 2],
    ] as const) {
      const page = await search(limit);
      expect(page.statusCode, page.body).toBe(200);
      expect(page.json().items, String(limit)).toHaveLength(size);
    }
  });

  it('pages as before within the bound, up to the largest safe integer', async () => {
    const triples = ['a', 'b', 'c'].map((name) => ({
      subject: { term: `<${EX}${name}>` },
      predicate: { term: `<${EX}p>` },
      object: { term: '"o"' },
    }));
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/triples/batch',
          payload: { mode: 'all-or-nothing', items: triples },
        })
      ).statusCode,
    ).toBe(201);
    const page = await list('offset=001&limit=01');
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json()).toMatchObject({ offset: 1, limit: 1 });
    expect(
      page.json().items.map((item: { subject: { rawValue: string } }) => item.subject.rawValue),
    ).toEqual([`${EX}b`]);
    const last = await list(`offset=${Number.MAX_SAFE_INTEGER}`);
    expect(last.statusCode, last.body).toBe(200);
    expect(last.json()).toMatchObject({ offset: Number.MAX_SAFE_INTEGER, items: [] });
  });
});
