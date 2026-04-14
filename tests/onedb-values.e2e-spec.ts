import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

describe('OneDB typed values integration', () => {
  const schemaSetupLockId = 20260414;
  let moduleRef: TestingModule;
  let databaseService: DatabaseService;
  let valueStorageService: ValueStorageService;
  let valueReadService: ValueReadService;
  const createdValueListIds: string[] = [];

  beforeAll(async () => {
    process.env.DB_HOST = process.env.DB_HOST ?? '127.0.0.1';
    process.env.DB_NAME = process.env.DB_NAME ?? 'onedb_schema_test_codex';
    process.env.DB_USER = process.env.DB_USER ?? 'postgres';
    process.env.DB_PASSWORD = process.env.DB_PASSWORD ?? 'postgres';

    moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule, OneDbTypedValuesModule],
    }).compile();

    databaseService = moduleRef.get(DatabaseService);
    valueStorageService = moduleRef.get(ValueStorageService);
    valueReadService = moduleRef.get(ValueReadService);

    const schemaSql = readFileSync(join(process.cwd(), 'sql', 'OneDB Postgres.sql'), 'utf8');

    await databaseService.query('SELECT pg_advisory_lock($1)', [schemaSetupLockId]);

    try {
      await databaseService.query(schemaSql);
    } finally {
      await databaseService.query('SELECT pg_advisory_unlock($1)', [schemaSetupLockId]);
    }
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
      input: { type: 'boolean', value: true } as const,
      expected: { dataTypeId: 17, dataType: 'dtBit', rawValue: true },
    },
    {
      input: { type: 'integer', value: 2026 } as const,
      expected: { dataTypeId: 3, dataType: 'dtInt', rawValue: 2026 },
    },
    {
      input: { type: 'uri', value: 'https://example.org/fhir/Patient/42' } as const,
      expected: { dataTypeId: 13, dataType: 'dtVarChar', rawValue: 'https://example.org/fhir/Patient/42' },
    },
    {
      input: { type: 'string', value: 'x'.repeat(300) } as const,
      expected: { dataTypeId: 16, dataType: 'dtNVarCharMax', rawValue: 'x'.repeat(300) },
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
});
