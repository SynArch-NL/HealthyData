import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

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

  beforeAll(async (context) => {
    configureOneDbTestEnv();
    const readiness = await ensureOneDbTestDatabaseReadiness();

    if (!readiness.available) {
      ((context as unknown) as { skip: (note?: string) => void }).skip(readiness.reason);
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
      expected: { dataTypeId: 11, dataType: 'dtString', rawValue: 'https://example.org/fhir/Patient/42' },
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

    await expect(valueReadService!.readValue(valueListId)).resolves.toEqual({
      valueListId,
      dataTypeId: expected.dataTypeId,
      dataType: expected.dataType,
      rawValue: expected.rawValue,
    });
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
      'SELECT COUNT(*)::text AS "count" FROM "dtString" WHERE "value" = $1',
      ['https://example.org/fhir/Patient/reused'],
    );

    expect(valueListCount.rows[0]?.count).toBe('1');
    expect(typedValueCount.rows[0]?.count).toBe('1');
  });
});
