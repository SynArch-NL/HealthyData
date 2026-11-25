import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { toTripleFilterInput } from '../src/api/triples/triples.request-mapper';
import type { TripleQueryDto } from '../src/api/triples/triples.contracts';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import { configureOneDbTestEnv, ensureOneDbTestDatabase, ensureOneDbTestSchema, resetOneDbTestData } from './onedb-test-db';

const EX = 'https://triples-offset.test/';

// An offset beyond what PostgreSQL and JavaScript take reached PostgreSQL and answered 500 (#173).
describe('The offset of GET /triples', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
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

  const list = (query: string) => app.inject({ method: 'GET', url: `/triples?${query}` });

  it.each([
    ['above PostgreSQL\'s bigint (the steps of the issue)', '9223372036854775808'],
    ['in exponent notation (the steps of the issue)', '1e21'],
    ['one above the largest safe integer', '9007199254740992'],
    ['far above it, as a decimal', '9007199254740993.5'],
  ])('answers 400 naming offset for an offset %s', async (_case, offset) => {
    const response = await list(`offset=${offset}`);
    expect(response.statusCode, response.body).toBe(400);
    // The DTO refuses it; the request mapper's check is the second line (below).
    expect(response.json().message).toContain(`offset must not be greater than ${Number.MAX_SAFE_INTEGER}`);
  });

  it('pages as before within the bound, up to the largest safe integer', async () => {
    const triples = ['a', 'b', 'c'].map((name) => ({ subject: { term: `<${EX}${name}>` }, predicate: { term: `<${EX}p>` }, object: { term: '"o"' } }));
    expect((await app.inject({ method: 'POST', url: '/triples/batch', payload: { mode: 'all-or-nothing', items: triples } })).statusCode).toBe(201);
    const page = await list('offset=1&limit=1');
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json()).toMatchObject({ offset: 1, limit: 1 });
    expect(page.json().items.map((item: { subject: { rawValue: string } }) => item.subject.rawValue)).toEqual([`${EX}b`]);
    const last = await list(`offset=${Number.MAX_SAFE_INTEGER}`);
    expect(last.statusCode, last.body).toBe(200);
    expect(last.json()).toMatchObject({ offset: Number.MAX_SAFE_INTEGER, items: [] });
  });

  // The request mapper's own check, for a caller without the ValidationPipe.
  it.each([
    ['a number above the largest safe integer', 1e21],
    ['a string above it', '9223372036854775808'],
  ])('refuses %s in the request mapper too', (_case, offset) => {
    expect(() => toTripleFilterInput({ offset } as unknown as TripleQueryDto)).toThrow(`offset must be an integer between 0 and ${Number.MAX_SAFE_INTEGER}`);
  });
});
