import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ConfigModule } from '../src/config/config.module';
import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  normalizeOneDbDataTypeId,
  normalizeOneDbId,
} from '../src/infrastructure/onedb-values/one-db-value.db.util';
import { ONE_DB_VALUE_MAPPINGS } from '../src/infrastructure/onedb-values/one-db-value.mapping';
import type { ValueColumnType } from '../src/infrastructure/onedb-values/one-db-value.tables';
import type { ValueStorageInput } from '../src/infrastructure/onedb-values/one-db-value.types';
import { OneDbTypedValuesModule } from '../src/infrastructure/onedb-values/onedb-typed-values.module';
import { ValueReadService } from '../src/infrastructure/onedb-values/value-read.service';
import { ValueStorageService } from '../src/infrastructure/onedb-values/value-storage.service';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

/**
 * The constraint that keeps the values of a table without a qualifier unique, by the type of its
 * `value` column: a unique btree constraint (`u`) for a fixed size, an exclusion constraint over a
 * hash index (`x`) for a variable length. A new column type does not compile until it is here.
 */
const VALUE_UNIQUENESS: Record<ValueColumnType, 'u' | 'x'> = {
  smallint: 'u',
  integer: 'u',
  bigint: 'u',
  numeric: 'x',
  real: 'u',
  'double precision': 'u',
  date: 'u',
  time: 'u',
  timestamp: 'u',
  text: 'x',
  boolean: 'u',
  bytea: 'x',
};

describe('OneDB typed values integration', () => {
  let moduleRef: TestingModule | undefined;
  let databaseService: DatabaseService | undefined;
  let valueStorageService: ValueStorageService | undefined;
  let valueReadService: ValueReadService | undefined;

  beforeAll(async () => {
    configureOneDbTestEnv();
    // Fails, like every suite that needs PostgreSQL, when it is unreachable.
    await ensureOneDbTestDatabase();

    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot(), DatabaseModule, OneDbTypedValuesModule],
    }).compile();

    const resolvedDatabaseService = moduleRef.get(DatabaseService);
    databaseService = resolvedDatabaseService;
    valueStorageService = moduleRef.get(ValueStorageService);
    valueReadService = moduleRef.get(ValueReadService);

    await ensureOneDbTestSchema(resolvedDatabaseService);
  });

  beforeEach(async () => {
    await resetOneDbTestData(databaseService!);
  });

  afterAll(async () => {
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  /** Stores one value as a write does, in a transaction. */
  const storeValue = (input: ValueStorageInput) =>
    databaseService!.transaction((executor) =>
      valueStorageService!.storeValueInTransaction(executor, input),
    );

  it('stores and reads strings through valueList and dtString', async () => {
    const valueListId = await storeValue({
      type: 'string',
      value: 'openEHR value',
    });

    const valueListRow = await databaseService!.query<{
      dataTypeId: string | number | bigint;
      valueId: string | number | bigint;
    }>('SELECT "dataTypeId", "valueId" FROM "valueList" WHERE "id" = $1', [valueListId]);
    const storedReference = valueListRow.rows[0];

    expect(normalizeOneDbDataTypeId(storedReference?.dataTypeId, 'valueList.dataTypeId')).toBe(11);

    const rawValueRow = await databaseService!.query<{ value: string }>(
      'SELECT "value" FROM "dtString" WHERE "id" = $1',
      [normalizeOneDbId(storedReference?.valueId, 'valueList.valueId')],
    );

    expect(rawValueRow.rows[0]?.value).toBe('openEHR value');
    await expect(valueReadService!.readValue(valueListId)).resolves.toEqual({
      valueListId,
      dataTypeId: 11,
      dataType: 'dtString',
      rawValue: 'openEHR value',
    });
  });

  // The inputs are values as the parse of their datatype gives them (#140), which the storage
  // mapping writes as they are.
  it.each([
    {
      input: { type: 'boolean', value: true } as const,
      expected: { dataTypeId: 12, dataType: 'dtBoolean', rawValue: true },
    },
    {
      input: { type: 'short', value: 200 } as const,
      expected: { dataTypeId: 1, dataType: 'dtShort', rawValue: 200 },
    },
    {
      input: { type: 'int', value: 2026 } as const,
      expected: { dataTypeId: 2, dataType: 'dtInt', rawValue: 2026 },
    },
    {
      input: { type: 'long', value: '3000000000' } as const,
      expected: { dataTypeId: 3, dataType: 'dtLong', rawValue: '3000000000' },
    },
    {
      input: { type: 'integer', value: '9223372036854775808' } as const,
      expected: { dataTypeId: 5, dataType: 'dtInteger', rawValue: '9223372036854775808' },
    },
    {
      input: { type: 'decimal', value: '9876543210.5' } as const,
      expected: { dataTypeId: 4, dataType: 'dtDecimal', rawValue: '9876543210.5' },
    },
    {
      input: { type: 'numeric', value: '12.5' } as const,
      expected: { dataTypeId: 4, dataType: 'dtDecimal', rawValue: '12.5' },
    },
    {
      input: { type: 'double', value: 12.5 } as const,
      expected: { dataTypeId: 7, dataType: 'dtDouble', rawValue: 12.5 },
    },
    {
      input: { type: 'float', value: 12.5 } as const,
      expected: { dataTypeId: 6, dataType: 'dtFloat', rawValue: Math.fround(12.5) },
    },
    {
      input: { type: 'date', value: '2026-04-15' } as const,
      expected: { dataTypeId: 8, dataType: 'dtDate', rawValue: '2026-04-15' },
    },
    {
      input: { type: 'time', value: '13:45:00.123' } as const,
      expected: { dataTypeId: 9, dataType: 'dtTime', rawValue: '13:45:00.123' },
    },
    {
      input: { type: 'dateTime', value: '2026-04-15T13:45:00.000Z' } as const,
      expected: { dataTypeId: 10, dataType: 'dtDateTime', rawValue: '2026-04-15T13:45:00.000Z' },
    },
    {
      input: { type: 'uri', value: 'https://example.org/fhir/Patient/42' } as const,
      expected: {
        dataTypeId: 14,
        dataType: 'dtIri',
        rawValue: 'https://example.org/fhir/Patient/42',
      },
    },
    {
      input: {
        type: 'typedLiteral',
        value: 'https://example.org/fhir/Patient/42',
        datatype: 'http://www.w3.org/2001/XMLSchema#anyURI',
      } as const,
      expected: {
        dataTypeId: 15,
        dataType: 'dtTypedLiteral',
        rawValue: 'https://example.org/fhir/Patient/42',
        datatype: 'http://www.w3.org/2001/XMLSchema#anyURI',
      },
    },
    {
      input: { type: 'langString', value: 'Hallo', language: 'nl' } as const,
      expected: { dataTypeId: 16, dataType: 'dtLangString', rawValue: 'Hallo', language: 'nl' },
    },
    {
      input: { type: 'string', value: 'plain ascii' } as const,
      expected: { dataTypeId: 11, dataType: 'dtString', rawValue: 'plain ascii' },
    },
    {
      input: { type: 'string', value: 'x'.repeat(300) } as const,
      expected: { dataTypeId: 11, dataType: 'dtString', rawValue: 'x'.repeat(300) },
    },
    {
      input: { type: 'hexBinary', value: '0A0B' } as const,
      expected: { dataTypeId: 13, dataType: 'dtBinary', rawValue: '0A0B' },
    },
  ])('round-trips $input.type values through the mapped dt-table', async ({ input, expected }) => {
    const valueListId = await storeValue(input);

    await expect(valueReadService!.readValue(valueListId)).resolves.toEqual({
      valueListId,
      ...expected,
    });
  });

  it('stores, reuses, and reads text far above the btree index entry limit', async () => {
    // Text that does not compress, so that only a btree-free uniqueness check can store it.
    const longText = pseudoRandomText(100_000);
    const firstValueListId = await storeValue({ type: 'string', value: longText });
    const secondValueListId = await storeValue({ type: 'string', value: longText });

    expect(secondValueListId).toBe(firstValueListId);
    await expect(valueReadService!.readValue(firstValueListId)).resolves.toMatchObject({
      dataType: 'dtString',
      rawValue: longText,
    });
    const typedValueCount = await databaseService!.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "dtString" WHERE "value" = $1',
      [longText],
    );
    expect(typedValueCount.rows[0]?.count).toBe('1');
  });

  it('stores, reuses, and reads binary values far above the btree index entry limit', async () => {
    const bytes = pseudoRandomText(65_536, '0123456789ABCDEF').slice(0, 65_536);
    const firstValueListId = await storeValue({ type: 'hexBinary', value: bytes });
    const secondValueListId = await storeValue({ type: 'hexBinary', value: bytes });

    expect(secondValueListId).toBe(firstValueListId);
    await expect(valueReadService!.readValue(firstValueListId)).resolves.toMatchObject({
      dataType: 'dtBinary',
      rawValue: bytes,
    });
  });

  it('returns the IDs of a batch in its order, for new, existing, and repeated values', async () => {
    const longText = pseudoRandomText(20_000);
    const existingId = await storeValue({ type: 'string', value: 'existing' });
    const ids = await databaseService!.transaction((executor) =>
      valueStorageService!.storeValuesInTransaction(executor, [
        { type: 'string', value: 'new' },
        { type: 'string', value: longText },
        { type: 'string', value: 'existing' },
        { type: 'string', value: longText },
      ]),
    );

    expect(ids[2]).toBe(existingId);
    expect(ids[3]).toBe(ids[1]);
    expect(new Set(ids).size).toBe(3);
    await expect(valueReadService!.readValue(ids[0]!)).resolves.toMatchObject({ rawValue: 'new' });
    await expect(valueReadService!.readValue(ids[1]!)).resolves.toMatchObject({
      rawValue: longText,
    });
  });

  // Every table of the mapping (#140), so a new table without its constraint fails here. The
  // repository inserts with ON CONFLICT DO NOTHING and reads the ids back by value, so a table
  // without one keeps a value twice and its reads fail. A value of a fixed size has a unique btree
  // constraint, one of variable length an exclusion constraint over a hash index (a btree entry
  // holds at most 2704 bytes), and a qualified value a unique index on its qualifier and the hash
  // of the value (`sql/OneDB Postgres.sql`).
  it('keeps the values of every table unique: variable-length ones with hash exclusion constraints, qualified ones within their qualifier, the others with btree', async () => {
    const tables = ONE_DB_VALUE_MAPPINGS.map((mapping) => mapping.tableName);
    const constraints = await databaseService!.query<{ name: string; type: string; table: string }>(
      `SELECT "con"."conname" AS "name", "con"."contype" AS "type", "cls"."relname" AS "table"
       FROM "pg_constraint" AS "con" JOIN "pg_class" AS "cls" ON "cls"."oid" = "con"."conrelid"
       WHERE "cls"."relname" = ANY($1::text[])`,
      [tables],
    );
    const indexes = await databaseService!.query<{ table: string; definition: string }>(
      `SELECT "tablename" AS "table", "indexdef" AS "definition" FROM "pg_indexes"
       WHERE "tablename" = ANY($1::text[])`,
      [tables],
    );
    const byName = new Map(constraints.rows.map((row) => [row.name, row]));

    for (const mapping of ONE_DB_VALUE_MAPPINGS) {
      const { tableName, qualifier } = mapping;
      if (qualifier) {
        const unique = new RegExp(
          `^CREATE UNIQUE INDEX .*\\("?${qualifier.column}"?, md5\\(value\\)\\)$`,
        );
        expect(
          indexes.rows.filter((row) => row.table === tableName && unique.test(row.definition)),
          tableName,
        ).toHaveLength(1);
        continue;
      }
      const type = VALUE_UNIQUENESS[mapping.columnType];
      const [name, other] = type === 'x' ? ['ex', 'uq'] : ['uq', 'ex'];
      const lower = tableName.toLowerCase();
      expect(byName.get(`${name}_${lower}_value`), tableName).toEqual({
        name: `${name}_${lower}_value`,
        type,
        table: tableName,
      });
      expect(byName.has(`${other}_${lower}_value`), tableName).toBe(false);
    }
  });

  it('reuses an existing valueList record when the same RDF-term is stored twice', async () => {
    const firstValueListId = await storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Patient/reused',
    });
    const secondValueListId = await storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Patient/reused',
    });

    expect(secondValueListId).toBe(firstValueListId);

    const valueListCount = await databaseService!.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "valueList" WHERE "id" = $1',
      [firstValueListId],
    );
    const typedValueCount = await databaseService!.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "dtIri" WHERE "value" = $1',
      ['https://example.org/fhir/Patient/reused'],
    );

    expect(valueListCount.rows[0]?.count).toBe('1');
    expect(typedValueCount.rows[0]?.count).toBe('1');
  });
});

/** Deterministic text that does not compress well. */
function pseudoRandomText(
  length: number,
  alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;',
): string {
  let seed = 20261009;
  let text = '';
  while (text.length < length) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    text += alphabet[seed % alphabet.length];
  }
  return text;
}
