import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

import type { DatabaseService } from '../src/infrastructure/db/database.service';
import { pgSslOptions } from '../src/infrastructure/db/pg-ssl-options';
import { parseEnv } from '../src/validation/env.schema';
import { configureTestAuthEnv } from './auth/test-client.helper';

let schemaInitializationPromise: Promise<void> | null = null;
let schemaSql: string | null = null;

export interface OneDbTestDatabaseReadiness {
  available: boolean;
  reason?: string;
}

export function configureOneDbTestEnv(): void {
  process.env.NODE_ENV = process.env.NODE_ENV ?? 'test';
  process.env.DB_HOST = process.env.DB_HOST ?? '127.0.0.1';
  process.env.DB_PORT = process.env.DB_PORT ?? '5432';
  process.env.DB_NAME = process.env.DB_NAME ?? 'onedb_schema_test_codex';
  process.env.DB_USER = process.env.DB_USER ?? 'postgres';
  process.env.DB_PASSWORD = process.env.DB_PASSWORD ?? 'postgres';
  // configureTestAuthEnv sets DB_SSL_MODE=disable unless DB_SSL_MODE is set.
  configureTestAuthEnv();
}

export async function ensureOneDbTestDatabase(): Promise<void> {
  const targetDatabaseName = process.env.DB_NAME;

  if (!targetDatabaseName) {
    throw new Error('DB_NAME must be configured before ensuring the OneDB test database');
  }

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

export async function ensureOneDbTestDatabaseReadiness(
  ensureDatabase: () => Promise<void> = ensureOneDbTestDatabase,
): Promise<OneDbTestDatabaseReadiness> {
  try {
    await ensureDatabase();

    return { available: true };
  } catch (error: unknown) {
    return {
      available: false,
      reason: `Skipping OneDB PostgreSQL e2e bootstrap${formatErrorMessage(error)}`,
    };
  }
}

export async function ensureOneDbTestSchema(databaseService: DatabaseService): Promise<void> {
  if (!schemaInitializationPromise) {
    schemaInitializationPromise = (async () => {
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
