import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  normalizeOneDbDataTypeId,
  normalizeOneDbId,
} from '../src/infrastructure/onedb-values/one-db-value.db.util';
import { getOneDbValueMappingByDataTypeId } from '../src/infrastructure/onedb-values/one-db-value.mapping';
import { OneDbTypedValuesModule } from '../src/infrastructure/onedb-values/onedb-typed-values.module';
import { ValueReadService } from '../src/infrastructure/onedb-values/value-read.service';
import { ValueStorageService } from '../src/infrastructure/onedb-values/value-storage.service';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabaseReadiness,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

describe('OneDB typed values integration', () => {
  let moduleRef: TestingModule | undefined;
  let databaseService: DatabaseService | undefined;
  let valueStorageService: ValueStorageService | undefined;
  let valueReadService: ValueReadService | undefined;
  const createdValueListIds: string[] = [];
  let oneDbSuiteReady = false;

  // Vitest 4 offers no skip in beforeAll, so each test skips itself when PostgreSQL is unreachable.

  let unavailable: string | undefined;

  beforeEach(({ skip }) => {

    if (unavailable) skip(unavailable);

  });


  beforeAll(async () => {
    configureOneDbTestEnv();
    const readiness = await ensureOneDbTestDatabaseReadiness();

    if (!readiness.available) {
      unavailable = readiness.reason;
      return;
    }

    moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule, OneDbTypedValuesModule],
    }).compile();

    const resolvedDatabaseService = moduleRef.get(DatabaseService);
    databaseService = resolvedDatabaseService;
    valueStorageService = moduleRef.get(ValueStorageService);
    valueReadService = moduleRef.get(ValueReadService);

    await ensureOneDbTestSchema(resolvedDatabaseService);
    await resetOneDbTestData(resolvedDatabaseService);
    oneDbSuiteReady = true;
  });

  afterEach(async () => {
    if (!oneDbSuiteReady || !databaseService) {
      return;
    }

    while (createdValueListIds.length > 0) {
      const valueListId = createdValueListIds.pop();

      if (!valueListId) {
        continue;
      }

      const valueListRow = await databaseService.query<{
        dataTypeId: string | number | bigint;
        valueId: string | number | bigint;
      }>('SELECT "dataTypeId", "valueId" FROM "valueList" WHERE "id" = $1', [valueListId]);
      const row = valueListRow.rows[0];

      if (!row) {
        continue;
      }

      const dataTypeId = normalizeOneDbDataTypeId(row.dataTypeId, 'valueList.dataTypeId');
      const valueId = normalizeOneDbId(row.valueId, 'valueList.valueId');
      const mapping = getOneDbValueMappingByDataTypeId(dataTypeId);

      await databaseService.transaction(async (executor) => {
        await executor.query('DELETE FROM "valueList" WHERE "id" = $1', [valueListId]);

        if (mapping) {
          await executor.query(`DELETE FROM "${mapping.tableName}" WHERE "id" = $1`, [valueId]);
        }
      });
    }
  });

  afterAll(async () => {
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  it('stores and reads strings through valueList and dtString', async () => {
    const valueListId = await valueStorageService!.storeValue({
      type: 'string',
      value: 'openEHR value',
    });

    createdValueListIds.push(valueListId);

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
      input: { type: 'decimal', value: '9876543210.500' } as const,
      expected: { dataTypeId: 4, dataType: 'dtDecimal', rawValue: '9876543210.5' },
    },
    {
      input: { type: 'numeric', value: 12.5 } as const,
      expected: { dataTypeId: 4, dataType: 'dtDecimal', rawValue: '12.5' },
    },
    {
      input: { type: 'double', value: '12.5' } as const,
      expected: { dataTypeId: 7, dataType: 'dtDouble', rawValue: 12.5 },
    },
    {
      input: { type: 'float', value: '12.5' } as const,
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
      input: { type: 'dateTime', value: '2026-04-15T15:45:00+02:00' } as const,
      expected: { dataTypeId: 10, dataType: 'dtDateTime', rawValue: '2026-04-15T13:45:00.000Z' },
    },
    {
      input: { type: 'uri', value: 'https://example.org/fhir/Patient/42' } as const,
      expected: { dataTypeId: 14, dataType: 'dtIri', rawValue: 'https://example.org/fhir/Patient/42' },
    },
    {
      input: { type: 'typedLiteral', value: 'https://example.org/fhir/Patient/42', datatype: 'http://www.w3.org/2001/XMLSchema#anyURI' } as const,
      expected: { dataTypeId: 15, dataType: 'dtTypedLiteral', rawValue: 'https://example.org/fhir/Patient/42', datatype: 'http://www.w3.org/2001/XMLSchema#anyURI' },
    },
    {
      input: { type: 'langString', value: 'Hallo', language: 'NL' } as const,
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
    const valueListId = await valueStorageService!.storeValue(input);

    createdValueListIds.push(valueListId);

    await expect(valueReadService!.readValue(valueListId)).resolves.toEqual({ valueListId, ...expected });
  });

  it('stores, reuses, and reads text far above the btree index entry limit', async () => {
    // Text that does not compress, so that only a btree-free uniqueness check can store it.
    const longText = pseudoRandomText(100_000);
    const firstValueListId = await valueStorageService!.storeValue({ type: 'string', value: longText });
    const secondValueListId = await valueStorageService!.storeValue({ type: 'string', value: longText });

    createdValueListIds.push(firstValueListId);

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
    const firstValueListId = await valueStorageService!.storeValue({ type: 'hexBinary', value: bytes });
    const secondValueListId = await valueStorageService!.storeValue({ type: 'hexBinary', value: bytes });

    createdValueListIds.push(firstValueListId);

    expect(secondValueListId).toBe(firstValueListId);
    await expect(valueReadService!.readValue(firstValueListId)).resolves.toMatchObject({
      dataType: 'dtBinary',
      rawValue: bytes,
    });
  });

  it('returns the IDs of a batch in its order, for new, existing, and repeated values', async () => {
    const longText = pseudoRandomText(20_000);
    const existingId = await valueStorageService!.storeValue({ type: 'string', value: 'existing' });
    const ids = await databaseService!.transaction((executor) =>
      valueStorageService!.storeValuesInTransaction(executor, [
        { type: 'string', value: 'new' },
        { type: 'string', value: longText },
        { type: 'string', value: 'existing' },
        { type: 'string', value: longText },
      ]),
    );

    createdValueListIds.push(...ids);

    expect(ids[2]).toBe(existingId);
    expect(ids[3]).toBe(ids[1]);
    expect(new Set(ids).size).toBe(3);
    await expect(valueReadService!.readValue(ids[0]!)).resolves.toMatchObject({ rawValue: 'new' });
    await expect(valueReadService!.readValue(ids[1]!)).resolves.toMatchObject({ rawValue: longText });
  });

  it('keeps variable-length values unique with hash exclusion constraints, other values with btree', async () => {
    const constraints = await databaseService!.query<{ name: string; type: string }>(
      `SELECT "conname" AS "name", "contype" AS "type" FROM "pg_constraint"
       WHERE "conname" LIKE 'uq_dt%' OR "conname" LIKE 'ex_dt%' ORDER BY "conname"`,
    );
    const byName = new Map(constraints.rows.map((row) => [row.name, row.type]));

    for (const table of ['dtdecimal', 'dtinteger', 'dtstring', 'dtbinary']) {
      expect(byName.get(`ex_${table}_value`), table).toBe('x');
      expect(byName.has(`uq_${table}_value`), table).toBe(false);
    }
    for (const table of ['dtshort', 'dtint', 'dtlong', 'dtfloat', 'dtdouble', 'dtdate', 'dttime', 'dtdatetime', 'dtboolean']) {
      expect(byName.get(`uq_${table}_value`), table).toBe('u');
    }
  });

  it('replaces the btree constraint of a database from before, keeping its values', async () => {
    const valueListId = await valueStorageService!.storeValue({ type: 'string', value: 'kept' });
    createdValueListIds.push(valueListId);
    // The state of a database from before the exclusion constraints.
    await databaseService!.query(
      'ALTER TABLE "dtString" DROP CONSTRAINT "ex_dtstring_value"; ALTER TABLE "dtString" ADD CONSTRAINT "uq_dtstring_value" UNIQUE ("value")',
    );

    await databaseService!.query(readFileSync(join(process.cwd(), 'sql', 'OneDB Postgres.sql'), 'utf8'));

    const constraints = await databaseService!.query<{ name: string }>(
      `SELECT "conname" AS "name" FROM "pg_constraint" WHERE "conname" IN ('uq_dtstring_value', 'ex_dtstring_value')`,
    );
    expect(constraints.rows.map((row) => row.name)).toEqual(['ex_dtstring_value']);
    await expect(valueReadService!.readValue(valueListId)).resolves.toMatchObject({ rawValue: 'kept' });
    await expect(valueStorageService!.storeValue({ type: 'string', value: 'kept' })).resolves.toBe(valueListId);
  });

  it('reuses an existing valueList record when the same RDF-term is stored twice', async () => {
    const firstValueListId = await valueStorageService!.storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Patient/reused',
    });
    const secondValueListId = await valueStorageService!.storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Patient/reused',
    });

    createdValueListIds.push(firstValueListId, secondValueListId);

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
function pseudoRandomText(length: number, alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;'): string {
  let seed = 20261009;
  let text = '';
  while (text.length < length) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    text += alphabet[seed % alphabet.length];
  }
  return text;
}
