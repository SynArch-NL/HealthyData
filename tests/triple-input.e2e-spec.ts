import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import { configureOneDbTestEnv, ensureOneDbTestDatabase, ensureOneDbTestSchema, resetOneDbTestData } from './onedb-test-db';

const iri = (value: string) => ({ term: `<https://input.e2e/${value}>` });
const valid = { subject: iri('s'), predicate: iri('p'), object: { term: '"o"' } };
const ABOVE_BIGINT = '9223372036854775808';

// #126: a request with a missing or malformed part is the caller's mistake: 400 naming the field,
// never a 500 or the text of an internal error.
describe('Triple input that the API refuses with 400', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  const send = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
    app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}) });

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

  async function expect400(response: Awaited<ReturnType<typeof send>>, mentions: string) {
    expect(response.statusCode, response.body).toBe(400);
    expect(response.body).toContain(mentions);
    expect(response.body).not.toMatch(/TypeError|Cannot read properties|is not a function/);
  }

  const missingObject = { subject: iri('s'), predicate: iri('p') };
  const objectValue = { subject: iri('s'), predicate: iri('p'), object: { termType: 'literal', value: { a: 1 } } };

  it.each([
    ['a missing object', missingObject, 'object'],
    ['an object as a value', objectValue, 'value'],
    ['U+0000 in a term', { ...valid, object: { term: '"a\u0000b"' } }, 'U+0000'],
    ['U+0000 in a legacy value', { ...valid, object: { type: 'string', value: 'a\u0000b' } }, 'U+0000'],
  ])('%s, on POST /triples, in a batch item and in a transaction', async (_case, triple, mentions) => {
    await expect400(await send('POST', '/triples', triple), mentions);
    for (const mode of ['all-or-nothing', 'best-effort']) {
      const response = await send('POST', '/triples/batch', { mode, items: [valid, triple] });
      if (response.statusCode === 400) await expect400(response, mentions);
      else {
        // A best-effort batch may report the item instead; its message names the field all the same.
        expect(response.statusCode).toBe(201);
        expect(response.json().items[1]).toMatchObject({ success: false, error: { statusCode: 400 } });
        expect(JSON.stringify(response.json().items[1])).toContain(mentions);
      }
    }
    await expect400(await send('POST', '/triples/transaction', { deleteTripleIds: [], insert: [triple], dryRun: true }), mentions);
  });

  it('refuses ids that PostgreSQL could not take as a bigint, in the query, a cursor and a deletion', async () => {
    for (const name of ['tripleId', 'subjectId', 'predicateId', 'objectId', 'cursor']) {
      await expect400(await send('GET', `/triples?${name}=abc`), name);
      await expect400(await send('GET', `/triples?${name}=${ABOVE_BIGINT}`), name);
    }
    expect((await send('GET', '/triples?subjectId=9223372036854775807')).statusCode).toBe(200);
    await expect400(await send('POST', '/triples/transaction', { deleteTripleIds: [ABOVE_BIGINT], insert: [], dryRun: true }), 'deleteTripleIds');
  });

  it('refuses U+0000 in a filter value of the query', async () => {
    await expect400(await send('GET', `/triples?subjectType=string&subjectValue=${encodeURIComponent('a\u0000b')}`), 'U+0000');
  });
});
