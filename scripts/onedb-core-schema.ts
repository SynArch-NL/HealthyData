import type { QueryResult, QueryResultRow } from 'pg';

/** What runs a query: a `pg` client, or HD's `DatabaseService`. */
interface Queryable {
  query<T extends QueryResultRow>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

/** The tables without which neither the fixtures nor the tests can run. */
const REQUIRED_TABLES = ['dataTypes', 'valueList', 'Triples'];

/**
 * Fails unless the database holds OneDB's core tables: for `npm run seed`, which runs from
 * `scripts/` (also in the build stage of the image, without `tests/`), and for the test bootstrap.
 */
export async function assertOneDbCoreSchema(database: Queryable): Promise<void> {
  const existingTablesResult = await database.query<{ tableName: string }>(
    `SELECT table_name AS "tableName"
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = ANY($1::text[])`,
    [REQUIRED_TABLES],
  );

  const existingTables = new Set(existingTablesResult.rows.map((row) => row.tableName));
  const missingTables = REQUIRED_TABLES.filter((tableName) => !existingTables.has(tableName));

  if (missingTables.length > 0) {
    throw new Error(
      `OneDB schema is not initialized; missing required tables: ${missingTables.join(', ')}`,
    );
  }
}
