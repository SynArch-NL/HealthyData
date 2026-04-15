import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  getOneDbValueMappingByDataTypeId,
} from '../src/infrastructure/onedb-values/one-db-value.mapping';
import {
  normalizeOneDbDataTypeId,
  normalizeOneDbId,
} from '../src/infrastructure/onedb-values/one-db-value.db.util';
import { OneDbTypedValuesModule } from '../src/infrastructure/onedb-values/onedb-typed-values.module';
import { ValueReadService } from '../src/infrastructure/onedb-values/value-read.service';
import { ValueStorageService } from '../src/infrastructure/onedb-values/value-storage.service';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

describe('OneDB typed values integration', () => {
  let moduleRef: TestingModule;
  let databaseService: DatabaseService;
  let valueStorageService: ValueStorageService;
  let valueReadService: ValueReadService;
  const createdValueListIds: string[] = [];

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();

    moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule, OneDbTypedValuesModule],
    }).compile();

    databaseService = moduleRef.get(DatabaseService);
    valueStorageService = moduleRef.get(ValueStorageService);
    valueReadService = moduleRef.get(ValueReadService);

    await ensureOneDbTestSchema(databaseService);
    await resetOneDbTestData(databaseService);
  });

  afterEach(async () => {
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
    await moduleRef.close();
  });

  it('stores and reads short strings through valueList and dtVarChar', async () => {
    const valueListId = await valueStorageService.storeValue({
      type: 'string',
      value: 'openEHR value',
    });

    createdValueListIds.push(valueListId);

    const valueListRow = await databaseService.query<{
      dataTypeId: string | number | bigint;
      valueId: string | number | bigint;
    }>('SELECT "dataTypeId", "valueId" FROM "valueList" WHERE "id" = $1', [valueListId]);
    const storedReference = valueListRow.rows[0];

    expect(normalizeOneDbDataTypeId(storedReference?.dataTypeId, 'valueList.dataTypeId')).toBe(13);

    const rawValueRow = await databaseService.query<{ value: string }>(
      'SELECT "value" FROM "dtVarChar" WHERE "id" = $1',
      [normalizeOneDbId(storedReference?.valueId, 'valueList.valueId')],
    );

    expect(rawValueRow.rows[0]?.value).toBe('openEHR value');
    await expect(valueReadService.readValue(valueListId)).resolves.toEqual({
      valueListId,
      dataTypeId: 13,
      dataType: 'dtVarChar',
      rawValue: 'openEHR value',
    });
  });

  it.each([
    {
      input: { type: 'string', value: 'abcdefghij' } as const,
      expected: { dataTypeId: 12, dataType: 'dtChar', rawValue: 'abcdefghij' },
    },
    {
      input: { type: 'string', value: 'patiënt' } as const,
      expected: { dataTypeId: 15, dataType: 'dtNVarChar', rawValue: 'patiënt' },
    },
    {
      input: { type: 'string', value: 'übernachtß' } as const,
      expected: { dataTypeId: 14, dataType: 'dtNChar', rawValue: 'übernachtß' },
    },
  ])('chooses the best fitting text table for $input.value', async ({ input, expected }) => {
    const valueListId = await valueStorageService.storeValue(input);

    createdValueListIds.push(valueListId);

    await expect(valueReadService.readValue(valueListId)).resolves.toEqual({
      valueListId,
      dataTypeId: expected.dataTypeId,
      dataType: expected.dataType,
      rawValue: expected.rawValue,
    });
  });

  it.each([
    {
      input: { type: 'boolean', value: true } as const,
      expected: { dataTypeId: 17, dataType: 'dtBit', rawValue: true },
    },
    {
      input: { type: 'integer', value: 200 } as const,
      expected: { dataTypeId: 1, dataType: 'dtTinyInt', rawValue: 200 },
    },
    {
      input: { type: 'integer', value: -200 } as const,
      expected: { dataTypeId: 2, dataType: 'dtSmallInt', rawValue: -200 },
    },
    {
      input: { type: 'integer', value: 2026 } as const,
      expected: { dataTypeId: 2, dataType: 'dtSmallInt', rawValue: 2026 },
    },
    {
      input: { type: 'integer', value: 100000 } as const,
      expected: { dataTypeId: 3, dataType: 'dtInt', rawValue: 100000 },
    },
    {
      input: { type: 'integer', value: 3000000000n } as const,
      expected: { dataTypeId: 4, dataType: 'dtBigInt', rawValue: '3000000000' },
    },
    {
      input: { type: 'numeric', value: '9876543210' } as const,
      expected: { dataTypeId: 6, dataType: 'dtNumeric', rawValue: '9876543210' },
    },
    {
      input: { type: 'double', value: '12.5' } as const,
      expected: { dataTypeId: 7, dataType: 'dtFloat', rawValue: 12.5 },
    },
    {
      input: { type: 'float', value: '12.5' } as const,
      expected: { dataTypeId: 8, dataType: 'dtReal', rawValue: Math.fround(12.5) },
    },
    {
      input: { type: 'date', value: '2026-04-15' } as const,
      expected: { dataTypeId: 9, dataType: 'dtDate', rawValue: '2026-04-15' },
    },
    {
      input: { type: 'dateTime', value: '2026-04-15T15:45:00+02:00' } as const,
      expected: { dataTypeId: 10, dataType: 'dtDateTime', rawValue: '2026-04-15T13:45:00.000Z' },
    },
    {
      input: { type: 'uri', value: 'https://example.org/fhir/Patient/42' } as const,
      expected: { dataTypeId: 13, dataType: 'dtVarChar', rawValue: 'https://example.org/fhir/Patient/42' },
    },
    {
      input: { type: 'string', value: 'plain ascii' } as const,
      expected: { dataTypeId: 13, dataType: 'dtVarChar', rawValue: 'plain ascii' },
    },
    {
      input: { type: 'string', value: 'x'.repeat(300) } as const,
      expected: { dataTypeId: 16, dataType: 'dtNVarCharMax', rawValue: 'x'.repeat(300) },
    },
    {
      input: { type: 'hexBinary', value: '0A0B' } as const,
      expected: { dataTypeId: 18, dataType: 'dtBinary', rawValue: '0A0B' },
    },
  ])('round-trips $input.type values through the mapped dt-table', async ({ input, expected }) => {
    const valueListId = await valueStorageService.storeValue(input);

    createdValueListIds.push(valueListId);

    await expect(valueReadService.readValue(valueListId)).resolves.toEqual({
      valueListId,
      dataTypeId: expected.dataTypeId,
      dataType: expected.dataType,
      rawValue: expected.rawValue,
    });
  });

  it('reuses an existing valueList record when the same RDF-term is stored twice', async () => {
    const firstValueListId = await valueStorageService.storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Patient/reused',
    });
    const secondValueListId = await valueStorageService.storeValue({
      type: 'uri',
      value: 'https://example.org/fhir/Patient/reused',
    });

    createdValueListIds.push(firstValueListId, secondValueListId);

    expect(secondValueListId).toBe(firstValueListId);

    const valueListCount = await databaseService.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "valueList" WHERE "id" = $1',
      [firstValueListId],
    );
    const typedValueCount = await databaseService.query<{ count: string }>(
      'SELECT COUNT(*)::text AS "count" FROM "dtVarChar" WHERE "value" = $1',
      ['https://example.org/fhir/Patient/reused'],
    );

    expect(valueListCount.rows[0]?.count).toBe('1');
    expect(typedValueCount.rows[0]?.count).toBe('1');
  });
});
