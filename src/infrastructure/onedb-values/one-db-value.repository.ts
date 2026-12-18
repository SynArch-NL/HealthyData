import { Inject, Injectable } from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { normalizeOneDbDataTypeId, normalizeOneDbId } from './one-db-value.db.util';
import type {
  OneDbValueMapping,
  OneDbWriteValue,
  StoredPrimitiveValue,
} from './one-db-value.types';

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
  dtIri: 'text',
  dtTypedLiteral: 'text',
  dtLangString: 'text',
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

/**
 * A value to store in a typed value table, with the value of the table's qualifier column if it has
 * one.
 */
export interface TypedValueWrite {
  rawValue: OneDbWriteValue;
  qualifier?: string;
}

/**
 * A row of a typed value table: the value, and the qualifier it is stored under if the table has
 * one.
 */
export interface StoredValueRow {
  value: StoredPrimitiveValue;
  qualifier?: string;
}

/**
 * A value is unique within its table, or within its qualifier in a table that has one. The tables
 * of variable-length values index a hash of the value (see `sql/OneDB Postgres.sql`); a qualified
 * table indexes `(qualifier, md5(value))`, so a lookup compares the hash first to use that index.
 */
function valueMatch(table: string, input: string, mapping: OneDbValueMapping): string {
  return mapping.qualifier
    ? `md5("${table}"."value") = md5(${input}) AND "${table}"."value" = ${input}`
    : `"${table}"."value" = ${input}`;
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
    qualifier?: string,
  ): Promise<string> {
    const [row] = await this.insertTypedValues(executor, mapping, [
      { rawValue, ...(qualifier !== undefined ? { qualifier } : {}) },
    ]);

    return normalizeOneDbId(row?.id, `${mapping.tableName}.id`);
  }

  /**
   * Stores typed values that are not stored yet and returns the ID of every value, in the order of
   * `values`. `ON CONFLICT DO NOTHING` serves both the unique constraints and the exclusion
   * constraints of the variable-length tables (a conflict target would rule out the latter), and
   * leaves stored values untouched. A second statement sees the new and the existing values. A
   * qualified table first stores the qualifiers in its lookup table.
   */
  async insertTypedValues(
    executor: QueryExecutor,
    mapping: OneDbValueMapping,
    values: readonly TypedValueWrite[],
  ): Promise<Array<{ id: string; value: OneDbWriteValue; qualifier?: string }>> {
    if (values.length === 0) return [];
    // One array parameter instead of one per value: PostgreSQL takes at most 65,535 parameters
    // per statement.
    const columnType = valueColumnType(mapping.tableName);
    const rawValues = values.map((value) => value.rawValue);
    const qualifier = mapping.qualifier;
    if (!qualifier) {
      await executor.query(
        `INSERT INTO "${mapping.tableName}" ("value")
         SELECT "input"."value"
         FROM unnest($1::${columnType}[]) WITH ORDINALITY AS "input"("value", "position")
         ORDER BY "input"."position"
         ON CONFLICT DO NOTHING`,
        [rawValues],
      );
      const result = await executor.query<{ id: string | number | bigint; value: OneDbWriteValue }>(
        `SELECT "stored"."id", "stored"."value"
         FROM unnest($1::${columnType}[]) WITH ORDINALITY AS "input"("value", "position")
         INNER JOIN "${mapping.tableName}" AS "stored" ON "stored"."value" = "input"."value"
         ORDER BY "input"."position"`,
        [rawValues],
      );
      return mapStoredRows(mapping, values.length, result.rows);
    }

    const qualifiers = values.map((value) => {
      if (value.qualifier === undefined) {
        throw new Error(`A value in ${mapping.tableName} needs its ${qualifier.column}`);
      }
      return value.qualifier;
    });
    await executor.query(
      `INSERT INTO "${qualifier.lookupTable}" ("value")
       SELECT DISTINCT "input"."value" FROM unnest($1::text[]) AS "input"("value")
       ON CONFLICT ("value") DO NOTHING`,
      [qualifiers],
    );
    await executor.query(
      `INSERT INTO "${mapping.tableName}" ("value", "${qualifier.column}")
       SELECT "input"."value", "lookup"."id"
       FROM unnest($1::${columnType}[], $2::text[]) WITH ORDINALITY AS "input"("value", "qualifier", "position")
       INNER JOIN "${qualifier.lookupTable}" AS "lookup" ON "lookup"."value" = "input"."qualifier"
       ORDER BY "input"."position"
       ON CONFLICT DO NOTHING`,
      [rawValues, qualifiers],
    );
    const result = await executor.query<{
      id: string | number | bigint;
      value: OneDbWriteValue;
      qualifier: string;
    }>(
      `SELECT "stored"."id", "stored"."value", "lookup"."value" AS "qualifier"
       FROM unnest($1::${columnType}[], $2::text[]) WITH ORDINALITY AS "input"("value", "qualifier", "position")
       INNER JOIN "${qualifier.lookupTable}" AS "lookup" ON "lookup"."value" = "input"."qualifier"
       INNER JOIN "${mapping.tableName}" AS "stored"
         ON "stored"."${qualifier.column}" = "lookup"."id" AND ${valueMatch('stored', '"input"."value"', mapping)}
       ORDER BY "input"."position"`,
      [rawValues, qualifiers],
    );
    return mapStoredRows(mapping, values.length, result.rows);
  }

  /**
   * The values that PostgreSQL reads back for these floats once they are stored as `real`: its own
   * text form of each, as node-postgres parses it. Only the database knows that form exactly (it
   * depends on its float output rules and `extra_float_digits`), so a dry run asks it (#121).
   */
  async readBackReals(executor: QueryExecutor, values: readonly number[]): Promise<number[]> {
    if (values.length === 0) return [];
    const result = await executor.query<{ value: number }>(
      `SELECT "input"."value"
       FROM unnest($1::real[]) WITH ORDINALITY AS "input"("value", "position")
       ORDER BY "input"."position"`,
      [[...values]],
    );
    return result.rows.map((row) => row.value);
  }

  async insertValueList(
    executor: QueryExecutor,
    dataTypeId: number,
    valueId: string,
  ): Promise<string> {
    // DO NOTHING, not an upsert that sets a column to itself: onedb_api may not update a stored
    // row (#152). A stored row is read by a second statement, which in a write transaction (READ
    // COMMITTED) sees what other transactions committed before it.
    const inserted = await executor.query<{ id: string | number | bigint }>(
      `INSERT INTO "valueList" ("dataTypeId", "valueId")
       VALUES ($1, $2)
       ON CONFLICT ("dataTypeId", "valueId") DO NOTHING
       RETURNING "id"`,
      [dataTypeId, valueId],
    );
    const id =
      inserted.rows[0]?.id ??
      (
        await executor.query<{ id: string | number | bigint }>(
          `SELECT "id" FROM "valueList" WHERE "dataTypeId" = $1 AND "valueId" = $2`,
          [dataTypeId, valueId],
        )
      ).rows[0]?.id;

    return normalizeOneDbId(id, 'valueList.id');
  }

  async insertValueLists(
    executor: QueryExecutor,
    dataTypeId: number,
    valueIds: readonly string[],
  ): Promise<Array<{ id: string; valueId: string }>> {
    if (valueIds.length === 0) return [];
    // Two inputs can resolve to one stored value that only the database decides, such as strings
    // that differ only in a lone surrogate, which PostgreSQL stores as U+FFFD. Each value id goes
    // in once, so that the result has one row per stored value.
    const distinctValueIds = [...new Set(valueIds)];
    // DO NOTHING, as in insertValueList; the second statement reads the new and the stored rows.
    await executor.query(
      `INSERT INTO "valueList" ("dataTypeId", "valueId")
       SELECT $1::bigint, "input"."valueId"
       FROM unnest($2::bigint[]) WITH ORDINALITY AS "input"("valueId", "position")
       ORDER BY "input"."position"
       ON CONFLICT ("dataTypeId", "valueId") DO NOTHING`,
      [dataTypeId, distinctValueIds],
    );
    const result = await executor.query<{
      id: string | number | bigint;
      valueId: string | number | bigint;
    }>(
      `SELECT "stored"."id", "stored"."valueId"
       FROM unnest($2::bigint[]) WITH ORDINALITY AS "input"("valueId", "position")
       INNER JOIN "valueList" AS "stored"
         ON "stored"."dataTypeId" = $1::bigint AND "stored"."valueId" = "input"."valueId"
       ORDER BY "input"."position"`,
      [dataTypeId, distinctValueIds],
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
    const result = await executor.query<{
      id: string | number | bigint;
      dataTypeId: string | number | bigint;
      valueId: string | number | bigint;
    }>('SELECT "id", "dataTypeId", "valueId" FROM "valueList" WHERE "id" = ANY($1::bigint[])', [
      valueListIds,
    ]);

    return result.rows
      .map((row) => mapValueListRow(row))
      .filter((row): row is ValueListRow => row !== null);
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
  ): Promise<StoredValueRow | null> {
    const [row] = await this.findStoredValuesByIds(mapping, [valueId], executor);

    return row
      ? { value: row.value, ...(row.qualifier !== undefined ? { qualifier: row.qualifier } : {}) }
      : null;
  }

  async findStoredValuesByIds(
    mapping: OneDbValueMapping,
    valueIdsInput: readonly string[],
    executor: QueryExecutor = this.databaseService,
  ): Promise<Array<StoredValueRow & { id: string }>> {
    if (valueIdsInput.length === 0) {
      return [];
    }

    const valueIds = valueIdsInput.map((id) => normalizeOneDbId(id, `${mapping.tableName}.id`));
    const qualifier = mapping.qualifier;
    const result = await executor.query<{
      id: string | number | bigint;
      value: StoredPrimitiveValue;
      qualifier?: string;
    }>(
      qualifier
        ? `SELECT "stored"."id", "stored"."value", "lookup"."value" AS "qualifier"
           FROM "${mapping.tableName}" AS "stored"
           INNER JOIN "${qualifier.lookupTable}" AS "lookup" ON "lookup"."id" = "stored"."${qualifier.column}"
           WHERE "stored"."id" = ANY($1::bigint[])`
        : `SELECT "id", "value" FROM "${mapping.tableName}" WHERE "id" = ANY($1::bigint[])`,
      [valueIds],
    );

    return result.rows.map((row) => ({
      id: normalizeOneDbId(row.id, `${mapping.tableName}.id`),
      value: row.value,
      ...(row.qualifier !== undefined ? { qualifier: row.qualifier } : {}),
    }));
  }

  async findValueListIdsByExactValue(
    mapping: OneDbValueMapping,
    rawValue: OneDbWriteValue,
    qualifier?: string,
    executor: QueryExecutor = this.databaseService,
  ): Promise<string[]> {
    const result = await executor.query<{ id: string | number | bigint }>(
      `SELECT "valueList"."id"
       FROM "valueList"
       INNER JOIN "${mapping.tableName}" ON "${mapping.tableName}"."id" = "valueList"."valueId"
       ${qualifierJoin(mapping)}
       WHERE "valueList"."dataTypeId" = $1 AND ${valueMatch(mapping.tableName, '$2', mapping)}
       ${qualifierCondition(mapping, '$3')}
       ORDER BY "valueList"."id" ASC`,
      [mapping.dataTypeId, rawValue, ...(mapping.qualifier ? [qualifier] : [])],
    );

    return result.rows.map((row) => normalizeOneDbId(row.id, 'valueList.id'));
  }

  /**
   * The valueList IDs of many values of one table, per input position (an empty list for a value
   * that is not stored), in one statement with one array parameter per column: its shape does not
   * depend on the number of values.
   */
  async findValueListIdsByExactValues(
    mapping: OneDbValueMapping,
    values: readonly TypedValueWrite[],
    executor: QueryExecutor = this.databaseService,
  ): Promise<string[][]> {
    if (values.length === 0) return [];
    const columnType = valueColumnType(mapping.tableName);
    const rawValues = values.map((value) => value.rawValue);
    const qualifier = mapping.qualifier;
    const result = qualifier
      ? await executor.query<{ position: string; id: string | number | bigint }>(
          `SELECT "input"."position"::text AS "position", "valueList"."id"
         FROM unnest($2::${columnType}[], $3::text[]) WITH ORDINALITY AS "input"("value", "qualifier", "position")
         INNER JOIN "${qualifier.lookupTable}" AS "lookup" ON "lookup"."value" = "input"."qualifier"
         INNER JOIN "${mapping.tableName}" AS "stored"
           ON "stored"."${qualifier.column}" = "lookup"."id" AND ${valueMatch('stored', '"input"."value"', mapping)}
         INNER JOIN "valueList" ON "valueList"."valueId" = "stored"."id" AND "valueList"."dataTypeId" = $1
         ORDER BY "input"."position", "valueList"."id"`,
          [mapping.dataTypeId, rawValues, values.map((value) => value.qualifier ?? null)],
        )
      : await executor.query<{ position: string; id: string | number | bigint }>(
          `SELECT "input"."position"::text AS "position", "valueList"."id"
         FROM unnest($2::${columnType}[]) WITH ORDINALITY AS "input"("value", "position")
         INNER JOIN "${mapping.tableName}" AS "stored" ON ${valueMatch('stored', '"input"."value"', mapping)}
         INNER JOIN "valueList" ON "valueList"."valueId" = "stored"."id" AND "valueList"."dataTypeId" = $1
         ORDER BY "input"."position", "valueList"."id"`,
          [mapping.dataTypeId, rawValues],
        );
    const ids = values.map((): string[] => []);
    for (const row of result.rows) {
      ids[Number(row.position) - 1]?.push(normalizeOneDbId(row.id, 'valueList.id'));
    }
    return ids;
  }

  async findStoredValueIdsByExactValue(
    mapping: OneDbValueMapping,
    rawValue: OneDbWriteValue,
    qualifier?: string,
    executor: QueryExecutor = this.databaseService,
  ): Promise<string[]> {
    const result = await executor.query<{ id: string | number | bigint }>(
      `SELECT "${mapping.tableName}"."id" FROM "${mapping.tableName}"
       ${qualifierJoin(mapping)}
       WHERE ${valueMatch(mapping.tableName, '$1', mapping)}
       ${qualifierCondition(mapping, '$2')}
       ORDER BY "${mapping.tableName}"."id" ASC`,
      [rawValue, ...(mapping.qualifier ? [qualifier] : [])],
    );

    return result.rows.map((row) => normalizeOneDbId(row.id, `${mapping.tableName}.id`));
  }
}

function qualifierJoin(mapping: OneDbValueMapping): string {
  const qualifier = mapping.qualifier;
  return qualifier
    ? `INNER JOIN "${qualifier.lookupTable}" AS "lookup" ON "lookup"."id" = "${mapping.tableName}"."${qualifier.column}"`
    : '';
}

function qualifierCondition(mapping: OneDbValueMapping, parameter: string): string {
  return mapping.qualifier ? `AND "lookup"."value" = ${parameter}` : '';
}

function mapStoredRows(
  mapping: OneDbValueMapping,
  expected: number,
  rows: Array<{ id: string | number | bigint; value: OneDbWriteValue; qualifier?: string }>,
): Array<{ id: string; value: OneDbWriteValue; qualifier?: string }> {
  if (rows.length !== expected) {
    throw new Error(`Storing ${expected} values in ${mapping.tableName} found ${rows.length} IDs`);
  }
  return rows.map((row) => ({
    id: normalizeOneDbId(row.id, `${mapping.tableName}.id`),
    value: row.value,
    ...(row.qualifier !== undefined ? { qualifier: row.qualifier } : {}),
  }));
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
