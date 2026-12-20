import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { parseLiteralValue } from '../src/domain/datatypes/literal-datatypes';
import {
  literalDatatypeOfLegacyName,
  type TripleRawDatatype,
} from '../src/domain/triples/triple-values';
import type { ValueStorageInput } from '../src/infrastructure/onedb-values/one-db-value.types';
import { ValueStorageService } from '../src/infrastructure/onedb-values/value-storage.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

/** The storage input that the parse of a legacy type gives for a lexical form, as the API passes it. */
const parsed = (type: TripleRawDatatype, form: string): ValueStorageInput =>
  ({
    type,
    value: parseLiteralValue(literalDatatypeOfLegacyName(type)!, form, 'value'),
  }) as ValueStorageInput;

// #122: a batch stores its values in bulk. Two inputs that name one stored value, as the database
// decides equality, must give one value and one triple, not a 500.
describe('A batch with two spellings of one value', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let values: ValueStorageService;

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
    values = module.get(ValueStorageService);
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
  });

  const count = async (table: string) =>
    Number(
      (await db.query<{ count: string }>(`SELECT count(*)::text AS count FROM "${table}"`)).rows[0]!
        .count,
    );

  it('answers 201 with one stored time and one triple for "13:45:00.1" and "13:45:00.10"', async () => {
    const item = (time: string) => ({
      subject: { term: '<https://identity.e2e/s>' },
      predicate: { term: '<https://identity.e2e/at>' },
      object: { term: `"${time}"^^xsd:time` },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: { mode: 'all-or-nothing', items: [item('13:45:00.1'), item('13:45:00.10')] },
    });
    expect(response.statusCode, response.body).toBe(201);
    const [first, second] = response.json().items as Array<{ triple: { id: string } }>;
    expect(first!.triple.id).toBe(second!.triple.id);
    expect(await count('Triples')).toBe(1);
    expect(await count('dtTime')).toBe(1);
  });

  // One pair per table that normalizes a value, or that PostgreSQL stores alike where JavaScript
  // tells the inputs apart (a lone surrogate becomes U+FFFD in UTF-8). The storage mapping writes a
  // value as the parse of its datatype gave it (#140): a pair of two spellings that the parse makes
  // one value comes from it, and a pair of two values of the type of a storage input that
  // PostgreSQL stores alike is given as it is.
  it.each<[string, ValueStorageInput, ValueStorageInput]>([
    ['dtTime', { type: 'time', value: '13:45:00.1' }, { type: 'time', value: '13:45:00.10' }],
    ['dtDecimal', { type: 'decimal', value: '1.0' }, { type: 'decimal', value: '1.00' }],
    ['dtLong', { type: 'long', value: '7' }, { type: 'long', value: 7 }],
    ['dtDouble', parsed('double', '1.5'), parsed('double', '15e-1')],
    [
      'dtDateTime',
      { type: 'dateTime', value: '2026-01-01T00:00:00Z' },
      { type: 'dateTime', value: '2026-01-01T00:00:00.000Z' },
    ],
    [
      'dtDateTime',
      parsed('dateTime', '2026-01-01T00:00:00Z'),
      parsed('dateTime', '2026-01-01T01:00:00+01:00'),
    ],
    ['dtBinary', { type: 'hexBinary', value: 'ab' }, { type: 'hexBinary', value: 'AB' }],
    ['dtShort', parsed('short', '07'), parsed('short', '7')],
    ['dtInt', parsed('int', '+7'), { type: 'int', value: 7 }],
    ['dtInteger', { type: 'integer', value: '007' }, { type: 'integer', value: '7' }],
    ['dtFloat', parsed('float', '1.5'), { type: 'float', value: 1.5 }],
    // Two doubles that the same 32-bit float stores.
    ['dtFloat', { type: 'float', value: 1.5 }, { type: 'float', value: 1.5000000001 }],
    ['dtString', { type: 'string', value: 'a\uD800' }, { type: 'string', value: 'a\uDBFF' }],
    [
      'dtIri',
      { type: 'uri', value: 'https://identity.e2e/x\uD800' },
      { type: 'uri', value: 'https://identity.e2e/x\uDBFF' },
    ],
    [
      'dtTypedLiteral',
      {
        type: 'typedLiteral',
        value: 'a\uD800',
        datatype: 'http://www.w3.org/2001/XMLSchema#anyURI',
      },
      {
        type: 'typedLiteral',
        value: 'a\uDBFF',
        datatype: 'http://www.w3.org/2001/XMLSchema#anyURI',
      },
    ],
    [
      'dtTypedLiteral',
      { type: 'typedLiteral', value: 'a', datatype: 'https://identity.e2e/type\uD800' },
      { type: 'typedLiteral', value: 'a', datatype: 'https://identity.e2e/type\uDBFF' },
    ],
    [
      'dtLangString',
      { type: 'langString', value: 'a\uD800', language: 'en' },
      { type: 'langString', value: 'a\uDBFF', language: 'en' },
    ],
  ])(
    'stores two inputs of %s that are one value once, in one valueList row',
    async (table, first, second) => {
      const ids = await db.transaction((executor) =>
        values.storeValuesInTransaction(executor, [first, second, first]),
      );
      expect(new Set(ids).size).toBe(1);
      expect(await count(table)).toBe(1);
      expect(await count('valueList')).toBe(1);
    },
  );
});
