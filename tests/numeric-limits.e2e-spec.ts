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

const EX = 'https://numeric-limits.test/';
const iri = (value: string) => ({ term: `<${value}>` });
const triple = (object: object) => ({ subject: iri(`${EX}s`), predicate: iri(`${EX}p`), object });

// PostgreSQL's numeric holds at most 131,072 digits before the decimal point and 16,383 after it. A
// value beyond them failed in PostgreSQL with 500, and a dry run accepted it (#178).
// The parse of the datatype names the field it refuses (#140): `object` in the legacy style,
// `object.value` in the others.
const DECIMAL_MESSAGE =
  'object must be an xsd:decimal of at most 131072 digits before the decimal point and 16383 after it';
const INTEGER_MESSAGE = 'object.value must be an xsd:integer of at most 131072 digits';
const tooManyFractionDigits = { type: 'decimal', value: `0.${'9'.repeat(16_384)}` };
const tooManyIntegerDigits = { type: 'decimal', value: '9'.repeat(131_073) };
const tooLongInteger = {
  term: `"${'9'.repeat(131_073)}"^^<http://www.w3.org/2001/XMLSchema#integer>`,
};

describe('Numbers beyond the limits of PostgreSQL numeric', () => {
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

  const post = (payload: object) => app.inject({ method: 'POST', url: '/triples', payload });
  const batch = (mode: string, items: object[]) =>
    app.inject({ method: 'POST', url: '/triples/batch', payload: { mode, items } });
  const transaction = (payload: object) =>
    app.inject({ method: 'POST', url: '/triples/transaction', payload });

  it.each([
    [
      'a decimal with 16,384 fraction digits (the steps of the issue)',
      tooManyFractionDigits,
      DECIMAL_MESSAGE,
    ],
    ['a decimal with 131,073 integer digits', tooManyIntegerDigits, DECIMAL_MESSAGE],
    ['an xsd:integer with 131,073 digits', tooLongInteger, INTEGER_MESSAGE],
  ])(
    'answers 400 naming the limit for %s, written and in a dry run',
    async (_case, object, message) => {
      const written = await post(triple(object));
      expect(written.statusCode, written.body.slice(0, 300)).toBe(400);
      expect(written.json().message).toContain(message);
      const allOrNothing = await batch('all-or-nothing', [triple(object)]);
      expect(allOrNothing.statusCode).toBe(400);
      expect(allOrNothing.json().message).toContain(message);
      const bestEffort = await batch('best-effort', [triple(object)]);
      expect(bestEffort.json()).toMatchObject({
        succeeded: 0,
        failed: 1,
        items: [{ error: { statusCode: 400 } }],
      });
      expect(bestEffort.json().items[0].error.message).toContain(message);
      const dryRun = await transaction({
        deleteTripleIds: [],
        insert: [triple(object)],
        dryRun: true,
      });
      expect(dryRun.statusCode).toBe(400);
      expect(dryRun.json().message).toContain(message);
      // Nothing was stored.
      expect((await app.inject({ method: 'GET', url: '/triples' })).json().items).toEqual([]);
    },
  );

  it('refuses an oversized value in a commit as in its dry run', async () => {
    const valid = triple({ type: 'decimal', value: '1.5' });
    const dryRun = await transaction({ deleteTripleIds: [], insert: [valid], dryRun: true });
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    const commit = await transaction({
      deleteTripleIds: [],
      insert: [triple(tooManyFractionDigits)],
      dryRun: false,
      expectedStateHash: dryRun.json().expectedStateHash,
    });
    expect(commit.statusCode).toBe(400);
    expect(commit.json().message).toContain(DECIMAL_MESSAGE);
  });

  // A run of zeros that a non-zero digit ends took quadratic time before the limit was checked, also
  // for a client that may only read (the subject search parses its patterns' values), and a body-sized
  // integer took seconds in BigInt.
  it.each([
    [
      'a decimal with 200,000 fraction zeros before a 1, in a write',
      () => post(triple({ type: 'decimal', value: `0.${'0'.repeat(200_000)}1` })),
    ],
    [
      'a decimal with 200,000 fraction zeros before a 1, in a subject search',
      () =>
        app.inject({
          method: 'POST',
          url: '/triples/subjects/search',
          payload: {
            patterns: [
              {
                predicate: iri(`${EX}p`),
                objects: [{ type: 'decimal', value: `0.${'0'.repeat(200_000)}1` }],
              },
            ],
          },
        }),
    ],
    [
      'an xsd:integer of 900,000 digits',
      () =>
        post(
          triple({ term: `"${'9'.repeat(900_000)}"^^<http://www.w3.org/2001/XMLSchema#integer>` }),
        ),
    ],
  ])('refuses %s quickly', async (_case, send) => {
    const started = performance.now();
    const response = await send();
    expect(response.statusCode, response.body.slice(0, 300)).toBe(400);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('stores a value at the limits as before', async () => {
    const atLimits = `-${'9'.repeat(131_072)}.${'9'.repeat(16_383)}`;
    const integer = '9'.repeat(131_072);
    const response = await batch('all-or-nothing', [
      triple({ type: 'decimal', value: atLimits }),
      triple({ term: `"${integer}"^^<http://www.w3.org/2001/XMLSchema#integer>` }),
    ]);
    expect(response.statusCode, response.body.slice(0, 300)).toBe(201);
    const stored = (await app.inject({ method: 'GET', url: '/triples?limit=10' }))
      .json()
      .items.map((item: { object: { rawValue: string } }) => item.object.rawValue);
    expect(stored.sort()).toEqual([atLimits, integer].sort());
  });
});
