import { Inject, Injectable } from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { normalizeOneDbDataTypeId, normalizeOneDbId } from './one-db-value.db.util';
import type { OneDbValueMapping, SupportedPrimitiveValue } from './one-db-value.types';

interface ValueListRow {
  dataTypeId: number;
  valueId: string;
}

@Injectable()
export class OneDbValueRepository {
  constructor(
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
  ) {}

  async insertTypedValue(
    executor: QueryExecutor,
    mapping: OneDbValueMapping,
    rawValue: SupportedPrimitiveValue,
  ): Promise<string> {
    const result = await executor.query<{ id: string | number | bigint }>(
      `INSERT INTO "${mapping.tableName}" ("value") VALUES ($1) RETURNING "id"`,
      [rawValue],
    );

    return normalizeOneDbId(result.rows[0]?.id, `${mapping.tableName}.id`);
  }

  async insertValueList(
    executor: QueryExecutor,
    dataTypeId: number,
    valueId: string,
  ): Promise<string> {
    const result = await executor.query<{ id: string | number | bigint }>(
      'INSERT INTO "valueList" ("dataTypeId", "valueId") VALUES ($1, $2) RETURNING "id"',
      [dataTypeId, valueId],
    );

    return normalizeOneDbId(result.rows[0]?.id, 'valueList.id');
  }

  async findValueListById(valueListId: string): Promise<ValueListRow | null> {
    const result = await this.databaseService.query<{
      dataTypeId: string | number | bigint;
      valueId: string | number | bigint;
    }>(
      'SELECT "dataTypeId", "valueId" FROM "valueList" WHERE "id" = $1',
      [valueListId],
    );

    const row = result.rows[0];

    if (!row) {
      return null;
    }

    return {
      dataTypeId: normalizeOneDbDataTypeId(row.dataTypeId, 'valueList.dataTypeId'),
      valueId: normalizeOneDbId(row.valueId, 'valueList.valueId'),
    };
  }

  async findStoredValueById(
    mapping: OneDbValueMapping,
    valueId: string,
  ): Promise<SupportedPrimitiveValue | null> {
    const result = await this.databaseService.query<{ value: SupportedPrimitiveValue }>(
      `SELECT "value" FROM "${mapping.tableName}" WHERE "id" = $1`,
      [valueId],
    );

    return result.rows[0]?.value ?? null;
  }

  async findValueListIdsByExactValue(
    dataTypeId: number,
    tableName: string,
    rawValue: SupportedPrimitiveValue,
  ): Promise<string[]> {
    const result = await this.databaseService.query<{ id: string | number | bigint }>(
      `SELECT "valueList"."id"
       FROM "valueList"
       INNER JOIN "${tableName}" ON "${tableName}"."id" = "valueList"."valueId"
       WHERE "valueList"."dataTypeId" = $1 AND "${tableName}"."value" = $2
       ORDER BY "valueList"."id" ASC`,
      [dataTypeId, rawValue],
    );

    return result.rows.map((row) => normalizeOneDbId(row.id, 'valueList.id'));
  }
}
