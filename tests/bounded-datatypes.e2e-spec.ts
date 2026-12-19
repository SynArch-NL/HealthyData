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

const EX = 'https://bounded-datatypes.test/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const iri = (value: string) => ({ term: `<${value}>` });
const triple = (object: object) => ({ subject: iri(`${EX}s`), predicate: iri(`${EX}p`), object });

// The ranges as XSD gives them, written out here: the test must not follow a change of HD's constants.
const RANGES = [
  ['short', 'dtShort', { belowMin: '-32769', min: '-32768', max: '32767', aboveMax: '32768' }],
  [
    'int',
    'dtInt',
    { belowMin: '-2147483649', min: '-2147483648', max: '2147483647', aboveMax: '2147483648' },
  ],
  [
    'long',
    'dtLong',
    {
      belowMin: '-9223372036854775809',
      min: '-9223372036854775808',
      max: '9223372036854775807',
      aboveMax: '9223372036854775808',
    },
  ],
] as const;

// No test sent an xsd:short, xsd:int or xsd:long value through HTTP to the edge of what HD takes, or a
// lexical form that xsd:decimal or xsd:float does not have (#135). The limits of xsd:decimal and xsd:integer
// are in numeric-limits.e2e-spec.ts, the range of xsd:float in float-range.e2e-spec.ts.
describe('The bounded datatypes through POST /triples', () => {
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

  const post = (object: object) =>
    app.inject({ method: 'POST', url: '/triples', payload: triple(object) });
  const stored = async () =>
    (await app.inject({ method: 'GET', url: '/triples?limit=100' }))
      .json()
      .items.map(
        (item: { object: { dataType: string; rawValue: unknown; rdfTerm: string } }) => item.object,
      );

  /** The ways a client writes a value: the term style, the structured style and the legacy style; a JSON number where it is exact. */
  const styles = (type: string, value: string): Array<[string, object]> => [
    ['term', { term: `"${value}"^^<${XSD}${type}>` }],
    ['termType', { termType: 'literal', datatype: `xsd:${type}`, value }],
    ['type', { type, value }],
    ...(Number.isSafeInteger(Number(value))
      ? [['type, as a JSON number', { type, value: Number(value) }] as [string, object]]
      : []),
  ];

  describe.each(RANGES)('xsd:%s', (type, dataType, range) => {
    it.each([
      ['smallest', range.min],
      ['largest', range.max],
    ])('stores the %s value and reads it back', async (_edge, value) => {
      for (const [style, object] of styles(type, value)) {
        const response = await post(object);
        expect(response.statusCode, `${style}: ${response.body}`).toBe(201);
      }
      // Every style stores the same value, so the triple is there once.
      expect(await stored()).toEqual([
        expect.objectContaining({ dataType, rdfTerm: `"${value}"^^xsd:${type}` }),
      ]);
      const { rows } = await db.query<{ value: string }>(
        `SELECT "value"::text AS "value" FROM "${dataType}"`,
      );
      expect(rows).toEqual([{ value }]);
    });

    it.each([
      ['below the smallest', range.belowMin],
      ['above the largest', range.aboveMax],
    ])('answers 400 for the value %s', async (_edge, value) => {
      for (const [style, object] of styles(type, value)) {
        const response = await post(object);
        expect(response.statusCode, `${style}: ${response.body}`).toBe(400);
        expect(response.json().message, style).toContain(`must fit the xsd:${type} lexical range`);
      }
      expect(await stored()).toEqual([]);
    });

    it.each(['1.0', '1e3', 'one', ''])('answers 400 for %j, which is no integer', async (value) => {
      const response = await post({ type, value });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().message).toContain('must be a whole-number string');
      expect((await post({ term: `"${value}"^^<${XSD}${type}>` })).statusCode).toBe(400);
      expect(await stored()).toEqual([]);
    });
  });

  it.each([
    ['1.50', '1.5'],
    ['-0.10', '-0.1'],
    ['+7.0', '7'],
    ['.5', '0.5'],
    ['123456789012345678901234567890.123456789', '123456789012345678901234567890.123456789'],
  ])('stores the xsd:decimal %s exactly, as %s', async (value, canonical) => {
    for (const object of [{ term: `"${value}"^^<${XSD}decimal>` }, { type: 'decimal', value }]) {
      const response = await post(object);
      expect(response.statusCode, response.body).toBe(201);
    }
    expect(await stored()).toEqual([
      expect.objectContaining({ dataType: 'dtDecimal', rawValue: canonical }),
    ]);
  });

  it.each(['1e3', '1,5', '1.2.3', 'INF', 'ten', ''])(
    'answers 400 for %j, which is no xsd:decimal',
    async (value) => {
      const response = await post({ type: 'decimal', value });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().message).toContain('must be a valid xsd:decimal lexical form');
      expect((await post({ term: `"${value}"^^<${XSD}decimal>` })).statusCode).toBe(400);
      expect(await stored()).toEqual([]);
    },
  );

  it.each([
    ['1.5', 1.5],
    ['-2.5E-3', -0.0025],
    ['16777217', 16777216],
  ])('stores the xsd:float %s as the 32-bit value %d', async (value, read) => {
    for (const object of [
      { term: `"${value}"^^<${XSD}float>` },
      { type: 'float', value },
      { type: 'float', value: Number(value) },
    ]) {
      const response = await post(object);
      expect(response.statusCode, response.body).toBe(201);
    }
    const objects = await stored();
    expect(objects).toEqual([expect.objectContaining({ dataType: 'dtFloat' })]);
    expect(objects[0].rawValue).toBe(read);
  });

  it.each([
    ['1,5', 'must be a finite float lexical form'],
    ['ten', 'must be a finite float lexical form'],
    ['', 'must not be empty'],
  ])('answers 400 for %j, which is no xsd:float', async (value, message) => {
    const response = await post({ type: 'float', value });
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().message).toContain(message);
    expect((await post({ term: `"${value}"^^<${XSD}float>` })).statusCode).toBe(400);
    expect(await stored()).toEqual([]);
  });
});
