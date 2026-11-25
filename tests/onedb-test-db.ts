import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, type QueryResult } from 'pg';

import type { DatabaseService } from '../src/infrastructure/db/database.service';
import { pgSslOptions } from '../src/infrastructure/db/pg-ssl-options';
import { parseEnv } from '../src/validation/env.schema';
import { configureTestAuthEnv } from './auth/test-client.helper';

let schemaInitializationPromise: Promise<void> | null = null;
let schemaSql: string | null = null;

/** The database the suites use when `DB_NAME` is not set, and the one the guard always allows. */
export const ONEDB_TEST_DATABASE = 'onedb_schema_test_codex';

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

export async function ensureOneDbTestDatabase(): Promise<void> {
  // The name the app connects to: parseEnv trims DB_NAME.
  const targetDatabaseName = process.env.DB_NAME?.trim();

  if (!targetDatabaseName) {
    throw new Error('DB_NAME must be configured before ensuring the OneDB test database');
  }

  // Before the first connection: every suite that needs PostgreSQL calls this in its beforeAll.
  assertDisposableTestDatabase(targetDatabaseName);

  const maintenanceClient = await createMaintenanceClient();

  try {
    const existingDatabaseResult = await maintenanceClient.query<{ present: number }>(
      'SELECT 1 AS present FROM pg_database WHERE datname = $1',
      [targetDatabaseName],
    );

    if (existingDatabaseResult.rowCount && existingDatabaseResult.rowCount > 0) {
      return;
    }

    try {
      await maintenanceClient.query(`CREATE DATABASE ${quoteIdentifier(targetDatabaseName)}`);
    } catch (error: unknown) {
      if (!hasPostgresErrorCode(error, '42P04')) {
        throw error;
      }
    }
  } finally {
    await maintenanceClient.end();
  }
}

export async function ensureOneDbTestSchema(databaseService: DatabaseService): Promise<void> {
  if (!schemaInitializationPromise) {
    schemaInitializationPromise = (async () => {
      await assertDisposableTestConnection((sql) => databaseService.query(sql));
      const schemaDefinition = loadOneDbSchemaSql();

      await databaseService.query(schemaDefinition);
      await assertOneDbCoreSchema(databaseService);
    })().catch((error: unknown) => {
      schemaInitializationPromise = null;
      throw error;
    });
  }

  await schemaInitializationPromise;
}

export async function resetOneDbTestData(databaseService: DatabaseService): Promise<void> {
  await assertDisposableTestConnection((sql) => databaseService.query(sql));
  await assertOneDbCoreSchema(databaseService);
  await databaseService.query(
    'TRUNCATE TABLE "Triples", "valueList", "dtShort", "dtInt", "dtLong", "dtDecimal", "dtInteger", "dtFloat", "dtDouble", "dtDate", "dtTime", "dtDateTime", "dtString", "dtBoolean", "dtBinary", "dtIri", "dtTypedLiteral", "literalDatatypes", "dtLangString", "languageTags" RESTART IDENTITY',
  );
}

function loadOneDbSchemaSql(): string {
  if (!schemaSql) {
    schemaSql = readFileSync(join(process.cwd(), 'sql', 'OneDB Postgres.sql'), 'utf8');
  }

  return schemaSql;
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

async function createMaintenanceClient(): Promise<Client> {
  const candidateDatabases = ['postgres', 'template1'];
  // The same TLS settings as DatabaseService, client certificate included.
  const ssl = pgSslOptions(parseEnv(process.env));
  let lastError: unknown;

  for (const maintenanceDatabase of candidateDatabases) {
    const client = new Client({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 5432,
      database: maintenanceDatabase,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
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

  throw new Error(
    `Unable to connect to a PostgreSQL maintenance database ("postgres" or "template1") for test bootstrap${formatErrorMessage(lastError)}`,
  );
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
