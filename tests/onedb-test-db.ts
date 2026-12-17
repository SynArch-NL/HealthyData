import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, type QueryResult } from 'pg';

import type { DatabaseService } from '../src/infrastructure/db/database.service';
import { pgSslOptions } from '../src/infrastructure/db/pg-ssl-options';
import { parseEnv } from '../src/validation/env.schema';
import { configureTestAuthEnv } from './auth/test-client.helper';

let schemaCheckPromise: Promise<void> | null = null;

/** The database the suites use when `DB_NAME` is not set, and the one the guard always allows. */
export const ONEDB_TEST_DATABASE = 'onedb_schema_test_codex';

/**
 * The role HD connects as. The suites log in as a superuser, for the bootstrap, and
 * `ensureOneDbTestDatabase` makes this the current role of every later connection (`PGOPTIONS`, which
 * `pg` reads for each one). PostgreSQL checks privileges against the current role, so a statement of HD
 * that `onedb_api` may not run fails in the suite that reaches it, as it would in a stack (#138), except
 * `SET ROLE`: the user that logged in is still the superuser.
 */
const ONEDB_API_ROLE = 'onedb_api';

/**
 * Statements of a test itself that `onedb_api` may not run, for one `query()` without parameters:
 * `onedb_owner` for DDL and the schema file, as the migration step of a stack; `none` is the user
 * that logged in. Afterwards the connection is `onedb_api` again.
 */
export function asRole(role: 'onedb_owner' | 'none', sql: string): string {
  return `SET ROLE ${role}; ${sql.trim().replace(/;$/, '')}; RESET ROLE`;
}

/**
 * The test database guard. The suites empty the OneDB tables, drop and alter objects, create roles
 * and hand the database to `onedb_owner`, so they refuse any database but `ONEDB_TEST_DATABASE`,
 * unless `TEST_DB_DISPOSABLE` names that database: an opt-in per database, not a switch, so a value
 * left in a shell does not open every other database.
 */
export function assertDisposableTestDatabase(databaseName: string | undefined, env: NodeJS.ProcessEnv = process.env): void {
  if (databaseName === ONEDB_TEST_DATABASE) {
    return;
  }

  if (databaseName && env.TEST_DB_DISPOSABLE === databaseName) {
    return;
  }

  const target = databaseName ? `database ${JSON.stringify(databaseName)}` : 'a connection without a database name';
  throw new Error(
    `Test database guard: the test suites empty, drop and re-own objects in the database they connect to, and they refuse ${target}. ` +
      `They run against ${JSON.stringify(ONEDB_TEST_DATABASE)} (DB_NAME unset) or against the database that TEST_DB_DISPOSABLE names` +
      (databaseName ? ` (TEST_DB_DISPOSABLE=${databaseName}, only if its contents may be lost).` : '.'),
  );
}

/** Asks the connection which database it is on, and applies the guard to that name. */
export async function assertDisposableTestConnection(
  query: (sql: string) => Promise<QueryResult<{ databaseName: string }>>,
): Promise<void> {
  const result = await query('SELECT current_database() AS "databaseName"');
  assertDisposableTestDatabase(result.rows[0]?.databaseName);
}

export function configureOneDbTestEnv(): void {
  process.env.NODE_ENV = process.env.NODE_ENV ?? 'test';
  process.env.DB_HOST = process.env.DB_HOST ?? '127.0.0.1';
  process.env.DB_PORT = process.env.DB_PORT ?? '5432';
  process.env.DB_NAME = process.env.DB_NAME ?? ONEDB_TEST_DATABASE;
  process.env.DB_USER = process.env.DB_USER ?? 'postgres';
  process.env.DB_PASSWORD = process.env.DB_PASSWORD ?? 'postgres';
  // configureTestAuthEnv sets DB_SSL_MODE=disable unless DB_SSL_MODE is set.
  configureTestAuthEnv();
}

/**
 * Creates the test database when it is missing, removes the rows that could stop the schema from being
 * applied, applies the schema file and the files of the two database roles as the user of `DB_USER`,
 * and has every later connection run as `onedb_api`.
 */
export async function ensureOneDbTestDatabase(): Promise<void> {
  // The name the app connects to: parseEnv trims DB_NAME.
  const targetDatabaseName = process.env.DB_NAME?.trim();

  if (!targetDatabaseName) {
    throw new Error('DB_NAME must be configured before ensuring the OneDB test database');
  }

  // Before the first connection: every suite that needs PostgreSQL calls this in its beforeAll.
  assertDisposableTestDatabase(targetDatabaseName);

  const maintenanceClient = await connectFirst(['postgres', 'template1']);

  try {
    const existingDatabaseResult = await maintenanceClient.query<{ present: number }>(
      'SELECT 1 AS present FROM pg_database WHERE datname = $1',
      [targetDatabaseName],
    );

    if (!existingDatabaseResult.rowCount) {
      await maintenanceClient.query(`CREATE DATABASE ${quoteIdentifier(targetDatabaseName)}`).catch((error: unknown) => {
        if (!hasPostgresErrorCode(error, '42P04')) {
          throw error;
        }
      });
    }
  } finally {
    await maintenanceClient.end();
  }

  const bootstrapClient = await connectFirst([targetDatabaseName]);

  try {
    await assertDisposableTestConnection((sql) => bootstrapClient.query(sql));
    // A run that was stopped halfway the deduplication test left duplicates, which the schema's constraints refuse.
    await bootstrapClient.query(`DO $$ BEGIN
      IF to_regclass('"Triples"') IS NOT NULL THEN TRUNCATE "Triples", "valueList", "dtString"; END IF;
    END $$`);
    for (const file of ['OneDB Postgres.sql', 'OneDB Owner Role.sql', 'OneDB API Role.sql']) {
      await bootstrapClient.query(readFileSync(join(process.cwd(), 'sql', file), 'utf8'));
    }
  } finally {
    await bootstrapClient.end();
  }

  process.env.PGOPTIONS = `-c role=${ONEDB_API_ROLE}`;
}

/**
 * Checks, once per test file, that the application's connections reach a disposable database with
 * the schema, and that they run as `onedb_api`.
 */
export async function ensureOneDbTestSchema(databaseService: DatabaseService): Promise<void> {
  schemaCheckPromise ??= (async () => {
    await assertDisposableTestConnection((sql) => databaseService.query(sql));
    await assertOneDbCoreSchema(databaseService);
    const current = await databaseService.query<{ role: string }>('SELECT current_user AS "role"');
    if (current.rows[0]?.role !== ONEDB_API_ROLE) {
      throw new Error(`HD runs its statements as ${current.rows[0]?.role} and not as ${ONEDB_API_ROLE}: call ensureOneDbTestDatabase() before the application connects`);
    }
  })().catch((error: unknown) => {
    schemaCheckPromise = null;
    throw error;
  });

  await schemaCheckPromise;
}

export async function resetOneDbTestData(databaseService: DatabaseService): Promise<void> {
  await assertDisposableTestConnection((sql) => databaseService.query(sql));
  await assertOneDbCoreSchema(databaseService);
  await databaseService.query(
    asRole('onedb_owner', 'TRUNCATE TABLE "Triples", "valueList", "dtShort", "dtInt", "dtLong", "dtDecimal", "dtInteger", "dtFloat", "dtDouble", "dtDate", "dtTime", "dtDateTime", "dtString", "dtBoolean", "dtBinary", "dtIri", "dtTypedLiteral", "literalDatatypes", "dtLangString", "languageTags" RESTART IDENTITY'),
  );
}

async function assertOneDbCoreSchema(databaseService: DatabaseService): Promise<void> {
  const requiredTables = ['dataTypes', 'valueList', 'Triples'];
  const existingTablesResult = await databaseService.query<{ tableName: string }>(
    `SELECT table_name AS "tableName"
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = ANY($1::text[])`,
    [requiredTables],
  );

  const existingTables = new Set(existingTablesResult.rows.map((row) => row.tableName));
  const missingTables = requiredTables.filter((tableName) => !existingTables.has(tableName));

  if (missingTables.length > 0) {
    throw new Error(
      `OneDB test schema bootstrap is incomplete; missing required tables: ${missingTables.join(', ')}`,
    );
  }
}

/**
 * A client of the user of `DB_USER` on the test database, in that user's own role and not `onedb_api`.
 * For what only a superuser sees or may do with other sessions: `pg_stat_activity` hides their query and
 * state from `onedb_api`. The caller ends it.
 */
export function connectAsSuperuser(): Promise<Client> {
  return connectFirst([process.env.DB_NAME?.trim() || ONEDB_TEST_DATABASE]);
}

/** A client of the user of `DB_USER` on the first of the databases that can be reached, in that user's own role. */
async function connectFirst(databases: readonly string[]): Promise<Client> {
  // The same TLS settings as DatabaseService, client certificate included.
  const ssl = pgSslOptions(parseEnv(process.env));
  let lastError: unknown;

  for (const database of databases) {
    const client = new Client({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 5432,
      database,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      options: '-c role=none',
      ssl,
    });

    try {
      await client.connect();
      return client;
    } catch (error: unknown) {
      lastError = error;
      await client.end().catch(() => undefined);
    }
  }

  throw new Error(`Unable to connect to ${databases.join(' or ')} for the test bootstrap${formatErrorMessage(lastError)}`);
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return `: ${error.message}`;
  }

  return '';
}

function hasPostgresErrorCode(error: unknown, expectedCode: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === expectedCode
  );
}
