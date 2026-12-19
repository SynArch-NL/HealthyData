// A process time zone with daylight saving: node-postgres would read a timestamp in local time, and
// 2026-03-29 02:30 does not exist in it (the clocks jump from 02:00 to 03:00). The imports below are
// evaluated before this line, but Node applies a TZ set at run time to every later Date, the app is
// built in beforeAll, and the first test checks the offset.
process.env.TZ = 'Europe/Amsterdam';

import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  asRole,
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const ex = 'https://date-time.e2e/';
const iri = (value: string) => ({ term: `<${value}>` });

describe('xsd:dateTime and xsd:date values against PostgreSQL', () => {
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

  const write = (value: string, datatype: 'xsd:dateTime' | 'xsd:date') =>
    app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: iri(ex + 's'),
        predicate: iri(ex + 'at'),
        object: { termType: 'literal', value, datatype },
      },
    });
  const readBack = async (tripleId: string) =>
    (await app.inject({ method: 'GET', url: `/triples/${tripleId}` })).json().object
      .rawValue as string;

  it('runs in a time zone with daylight saving', () => {
    expect(new Date('2026-03-29T12:00:00Z').getTimezoneOffset()).toBe(-120);
  });

  it.each([
    ['0001-01-01T00:00:00Z', '0001-01-01T00:00:00.000Z', '0001-01-01 00:00:00'],
    ['2026-03-29T02:30:00Z', '2026-03-29T02:30:00.000Z', '2026-03-29 02:30:00'],
    ['2026-03-29T04:30:00+02:00', '2026-03-29T02:30:00.000Z', '2026-03-29 02:30:00'],
    ['2026-04-15T13:45:00.123456Z', '2026-04-15T13:45:00.123Z', '2026-04-15 13:45:00.123'],
  ])('stores the xsd:dateTime %s and reads it back as %s', async (value, canonical, stored) => {
    const created = await write(value, 'xsd:dateTime');
    expect(created.statusCode).toBe(201);
    expect(created.json().object.rawValue).toBe(canonical);
    expect(await readBack(created.json().tripleId)).toBe(canonical);
    const { rows } = await db.query<{ value: string }>(
      'SELECT "value"::text AS "value" FROM "dtDateTime"',
    );
    expect(rows).toEqual([{ value: stored }]);
  });

  it.each([
    '2026-02-30T00:00:00Z',
    'April 15, 2026 13:45:00 Z',
    '2026-04-15 13:45:00+02:00',
    '9999-12-31T23:59:59-05:00',
  ])('refuses the xsd:dateTime %s with 400', async (value) => {
    const refused = await write(value, 'xsd:dateTime');
    expect(refused.statusCode).toBe(400);
    expect((await db.query('SELECT 1 FROM "dtDateTime"')).rowCount).toBe(0);
  });

  it.each(['0001-01-01', '0099-12-31', '2024-02-29'])(
    'stores the xsd:date %s and reads it back unchanged',
    async (value) => {
      const created = await write(value, 'xsd:date');
      expect(created.statusCode).toBe(201);
      expect(await readBack(created.json().tripleId)).toBe(value);
    },
  );

  // Stored by an older HD (a UTC year after 9999) or by SQL outside the API (a year BC): HD reads them,
  // and they block no other write, which reads every stored value to validate.
  it('reads stored dates outside 0001 to 9999 and keeps writing', async () => {
    const created = await write('2026-04-15T13:45:00Z', 'xsd:dateTime');
    const date = await write('2026-04-15', 'xsd:date');
    await db.query(
      asRole('onedb_owner', `UPDATE "dtDateTime" SET "value" = '10000-01-01 04:59:59'`),
    );
    await db.query(asRole('onedb_owner', `UPDATE "dtDate" SET "value" = '0044-03-15 BC'`));
    expect(await readBack(created.json().tripleId)).toBe('10000-01-01T04:59:59.000Z');
    expect(await readBack(date.json().tripleId)).toBe('-0043-03-15');
    const other = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: { subject: iri(ex + 'other'), predicate: iri(ex + 'name'), object: { term: '"x"' } },
    });
    expect(other.statusCode).toBe(201);
  });

  // shacl-engine compares xsd:dateTime to the millisecond; HD stores no finer value, so what passed
  // validation is what is stored.
  it('stores the instant that SHACL validated', async () => {
    const shape = [
      [
        ex + 'S',
        'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
        { term: '<http://www.w3.org/ns/shacl#NodeShape>' },
      ],
      [ex + 'S', 'http://www.w3.org/ns/shacl#targetSubjectsOf', { term: `<${ex}at>` }],
      [ex + 'S', 'http://www.w3.org/ns/shacl#property', { term: `<${ex}S-at>` }],
      [ex + 'S-at', 'http://www.w3.org/ns/shacl#path', { term: `<${ex}at>` }],
      [
        ex + 'S-at',
        'http://www.w3.org/ns/shacl#maxInclusive',
        { term: '"2026-04-15T13:45:00.123Z"^^xsd:dateTime' },
      ],
    ].map(([subject, predicate, object]) => ({
      subject: iri(subject as string),
      predicate: iri(predicate as string),
      object,
    }));
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/triples/batch',
          payload: { mode: 'all-or-nothing', items: shape },
        })
      ).statusCode,
    ).toBe(201);
    expect((await write('2026-04-15T13:45:00.1239Z', 'xsd:dateTime')).statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json()).toMatchObject(
      { valid: true },
    );
  });

  it('refuses the xsd:date 2026-02-29 with 400', async () => {
    expect((await write('2026-02-29', 'xsd:date')).statusCode).toBe(400);
  });
});
