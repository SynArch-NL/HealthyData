import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { DatabaseService } from '../src/infrastructure/db/database.service';

let schemaInitializationPromise: Promise<void> | null = null;

export function configureOneDbTestEnv(): void {
  process.env.DB_HOST = process.env.DB_HOST ?? '127.0.0.1';
  process.env.DB_NAME = process.env.DB_NAME ?? 'onedb_schema_test_codex';
  process.env.DB_USER = process.env.DB_USER ?? 'postgres';
  process.env.DB_PASSWORD = process.env.DB_PASSWORD ?? 'postgres';
}

export async function ensureOneDbTestSchema(databaseService: DatabaseService): Promise<void> {
  if (!schemaInitializationPromise) {
    schemaInitializationPromise = (async () => {
      const schemaSql = readFileSync(join(process.cwd(), 'sql', 'OneDB Postgres.sql'), 'utf8');

      await databaseService.query(schemaSql);
    })().catch((error: unknown) => {
      schemaInitializationPromise = null;
      throw error;
    });
  }

  await schemaInitializationPromise;
}

export async function resetOneDbTestData(databaseService: DatabaseService): Promise<void> {
  await databaseService.query(
    'TRUNCATE TABLE "Triples", "valueList", "dtTinyInt", "dtSmallInt", "dtInt", "dtBigInt", "dtNumeric", "dtFloat", "dtReal", "dtDate", "dtDateTime", "dtDateTime2", "dtChar", "dtVarChar", "dtNChar", "dtNVarChar", "dtNVarCharMax", "dtBit", "dtBinary", "dtVarBinary" RESTART IDENTITY',
  );
}
