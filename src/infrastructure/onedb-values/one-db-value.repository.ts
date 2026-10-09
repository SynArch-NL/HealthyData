import { Inject, Injectable } from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { normalizeOneDbDataTypeId, normalizeOneDbId } from './one-db-value.db.util';
import type { OneDbValueMapping, OneDbWriteValue, StoredPrimitiveValue } from './one-db-value.types';

/** The column type of each typed value table, for array parameters. */
const VALUE_COLUMN_TYPES: Readonly<Record<string, string>> = {
  dtShort: 'smallint',
  dtInt: 'integer',
  dtLong: 'bigint',
  dtDecimal: 'numeric',
  dtInteger: 'numeric',
  dtFloat: 'real',
  dtDouble: 'double precision',
  dtDate: 'date',
  dtTime: 'time',
  dtDateTime: 'timestamp',
  dtString: 'text',
  dtBoolean: 'boolean',
  dtBinary: 'bytea',
};

function valueColumnType(tableName: string): string {
  const columnType = VALUE_COLUMN_TYPES[tableName];
  if (!columnType) {
    throw new Error(`Unknown typed value table ${tableName}`);
  }
  return columnType;
}

interface ValueListRow {
  id?: string;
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
    rawValue: OneDbWriteValue,
  ): Promise<string> {
    const [row] = await this.insertTypedValues(executor, mapping, [rawValue]);

    return normalizeOneDbId(row?.id, `${mapping.tableName}.id`);
  }

  /**
   * Stores typed values that are not stored yet and returns the ID of every value, in the order of
   * `rawValues`. `ON CONFLICT DO NOTHING` serves both the unique constraints and the exclusion
   * constraints of the variable-length tables (a conflict target would rule out the latter), and
   * leaves stored values untouched. A second statement sees the new and the existing values.
   */
  async insertTypedValues(
    executor: QueryExecutor,
    mapping: OneDbValueMapping,
    rawValues: readonly OneDbWriteValue[],
  ): Promise<Array<{ id: string; value: OneDbWriteValue }>> {
    if (rawValues.length === 0) return [];
    const placeholders = rawValues.map((_, index) => `($${index + 1})`);
    await executor.query(
      `INSERT INTO "${mapping.tableName}" ("value") VALUES ${placeholders.join(', ')}
       ON CONFLICT DO NOTHING`,
      rawValues,
    );
    const result = await executor.query<{ id: string | number | bigint; value: OneDbWriteValue }>(
      `SELECT "stored"."id", "stored"."value"
       FROM unnest($1::${valueColumnType(mapping.tableName)}[]) WITH ORDINALITY AS "input"("value", "position")
       INNER JOIN "${mapping.tableName}" AS "stored" ON "stored"."value" = "input"."value"
       ORDER BY "input"."position"`,
      [rawValues],
    );
    if (result.rows.length !== rawValues.length) {
      throw new Error(
        `Storing ${rawValues.length} values in ${mapping.tableName} found ${result.rows.length} IDs`,
      );
    }
    return result.rows.map((row) => ({
      id: normalizeOneDbId(row.id, `${mapping.tableName}.id`),
      value: row.value,
    }));
  }

  async insertValueList(
    executor: QueryExecutor,
    dataTypeId: number,
    valueId: string,
  ): Promise<string> {
    const result = await executor.query<{ id: string | number | bigint }>(
      `INSERT INTO "valueList" ("dataTypeId", "valueId")
       VALUES ($1, $2)
       ON CONFLICT ("dataTypeId", "valueId") DO UPDATE
       SET "dataTypeId" = EXCLUDED."dataTypeId"
       RETURNING "id"`,
      [dataTypeId, valueId],
    );

    return normalizeOneDbId(result.rows[0]?.id, 'valueList.id');
  }

  async insertValueLists(
    executor: QueryExecutor,
    dataTypeId: number,
    valueIds: readonly string[],
  ): Promise<Array<{ id: string; valueId: string }>> {
    if (valueIds.length === 0) return [];
    const params: unknown[] = [];
    const placeholders = valueIds.map((valueId) => {
      params.push(dataTypeId, valueId);
      return `($${params.length - 1}, $${params.length})`;
    });
    const result = await executor.query<{ id: string | number | bigint; valueId: string | number | bigint }>(
      `INSERT INTO "valueList" ("dataTypeId", "valueId") VALUES ${placeholders.join(', ')}
       ON CONFLICT ("dataTypeId", "valueId") DO UPDATE SET "valueId" = EXCLUDED."valueId"
       RETURNING "id", "valueId"`,
      params,
    );
    return result.rows.map((row) => ({
      id: normalizeOneDbId(row.id, 'valueList.id'),
      valueId: normalizeOneDbId(row.valueId, 'valueList.valueId'),
    }));
  }

  async findValueListById(valueListId: string): Promise<ValueListRow | null> {
    return this.findValueListByIdInExecutor(valueListId, this.databaseService);
  }

  async findValueListsByIds(
    valueListIdsInput: readonly string[],
    executor: QueryExecutor = this.databaseService,
  ): Promise<ValueListRow[]> {
    if (valueListIdsInput.length === 0) {
      return [];
    }

    const valueListIds = valueListIdsInput.map((id) => normalizeOneDbId(id, 'valueList.id'));
    const placeholders = valueListIds.map((_, index) => `$${index + 1}`);
    const result = await executor.query<{
      id: string | number | bigint;
      dataTypeId: string | number | bigint;
      valueId: string | number | bigint;
    }>(
      `SELECT "id", "dataTypeId", "valueId" FROM "valueList" WHERE "id" IN (${placeholders.join(', ')})`,
      valueListIds,
    );

    return result.rows.map((row) => mapValueListRow(row)).filter((row): row is ValueListRow => row !== null);
  }

  async findValueListByIdInExecutor(
    valueListId: string,
    executor: QueryExecutor,
  ): Promise<ValueListRow | null> {
    const result = await executor.query<{
      id: string | number | bigint;
      dataTypeId: string | number | bigint;
      valueId: string | number | bigint;
    }>('SELECT "id", "dataTypeId", "valueId" FROM "valueList" WHERE "id" = $1', [valueListId]);

    return mapValueListRow(result.rows[0]);
  }

  async findValueListByDataTypeAndValueId(
    dataTypeId: number,
    valueId: string,
    executor: QueryExecutor = this.databaseService,
  ): Promise<ValueListRow | null> {
    const result = await executor.query<{
      id: string | number | bigint;
      dataTypeId: string | number | bigint;
      valueId: string | number | bigint;
    }>(
      'SELECT "id", "dataTypeId", "valueId" FROM "valueList" WHERE "dataTypeId" = $1 AND "valueId" = $2 ORDER BY "id" ASC LIMIT 1',
      [dataTypeId, valueId],
    );

    return mapValueListRow(result.rows[0]);
  }

  async findStoredValueById(
    mapping: OneDbValueMapping,
    valueId: string,
    executor: QueryExecutor = this.databaseService,
  ): Promise<StoredPrimitiveValue | null> {
    const result = await executor.query<{ value: StoredPrimitiveValue }>(
      `SELECT "value" FROM "${mapping.tableName}" WHERE "id" = $1`,
      [valueId],
    );

    return result.rows[0]?.value ?? null;
  }

  async findStoredValuesByIds(
    mapping: OneDbValueMapping,
    valueIdsInput: readonly string[],
    executor: QueryExecutor = this.databaseService,
  ): Promise<Array<{ id: string; value: StoredPrimitiveValue }>> {
    if (valueIdsInput.length === 0) {
      return [];
    }

    const valueIds = valueIdsInput.map((id) => normalizeOneDbId(id, `${mapping.tableName}.id`));
    const placeholders = valueIds.map((_, index) => `$${index + 1}`);
    const result = await executor.query<{ id: string | number | bigint; value: StoredPrimitiveValue }>(
      `SELECT "id", "value" FROM "${mapping.tableName}" WHERE "id" IN (${placeholders.join(', ')})`,
      valueIds,
    );

    return result.rows.map((row) => ({
      id: normalizeOneDbId(row.id, `${mapping.tableName}.id`),
      value: row.value,
    }));
  }

  async findValueListIdsByExactValue(
    dataTypeId: number,
    tableName: string,
    rawValue: OneDbWriteValue,
    executor: QueryExecutor = this.databaseService,
  ): Promise<string[]> {
    const result = await executor.query<{ id: string | number | bigint }>(
      `SELECT "valueList"."id"
       FROM "valueList"
       INNER JOIN "${tableName}" ON "${tableName}"."id" = "valueList"."valueId"
       WHERE "valueList"."dataTypeId" = $1 AND "${tableName}"."value" = $2
       ORDER BY "valueList"."id" ASC`,
      [dataTypeId, rawValue],
    );

    return result.rows.map((row) => normalizeOneDbId(row.id, 'valueList.id'));
  }

  async findStoredValueIdsByExactValue(
    dataTypeId: number,
    tableName: string,
    rawValue: OneDbWriteValue,
    executor: QueryExecutor = this.databaseService,
  ): Promise<string[]> {
    const result = await executor.query<{ id: string | number | bigint }>(
      `SELECT "id" FROM "${tableName}" WHERE "value" = $1 ORDER BY "id" ASC`,
      [rawValue],
    );

    return result.rows.map((row) => normalizeOneDbId(row.id, `${tableName}.id`));
  }

  async findTypedValueIdByExactValue(
    executor: QueryExecutor,
    mapping: OneDbValueMapping,
    rawValue: OneDbWriteValue,
  ): Promise<string | null> {
    const result = await executor.query<{ id: string | number | bigint }>(
      `SELECT "id" FROM "${mapping.tableName}" WHERE "value" = $1 ORDER BY "id" ASC LIMIT 1`,
      [rawValue],
    );

    return result.rows[0]
      ? normalizeOneDbId(result.rows[0].id, `${mapping.tableName}.id`)
      : null;
  }
}

function mapValueListRow(
  row:
    | {
        id?: string | number | bigint;
        dataTypeId: string | number | bigint;
        valueId: string | number | bigint;
      }
    | undefined,
): ValueListRow | null {
  if (!row) {
    return null;
  }

  return {
    ...(row.id !== undefined ? { id: normalizeOneDbId(row.id, 'valueList.id') } : {}),
    dataTypeId: normalizeOneDbDataTypeId(row.dataTypeId, 'valueList.dataTypeId'),
    valueId: normalizeOneDbId(row.valueId, 'valueList.valueId'),
  };
}
