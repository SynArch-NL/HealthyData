import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  asRole,
  configureOneDbTestEnv,
  connectAsSuperuser,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const DT_TABLES = [
  'dtShort',
  'dtInt',
  'dtLong',
  'dtDecimal',
  'dtInteger',
  'dtFloat',
  'dtDouble',
  'dtDate',
  'dtTime',
  'dtDateTime',
  'dtString',
  'dtBoolean',
  'dtBinary',
  'dtIri',
  'dtTypedLiteral',
  'dtLangString',
];

/**
 * `sql/OneDB Postgres.sql` is applied again to existing databases: by the stack's `schema` service
 * on every start, and by the bootstrap of every test file that needs a database. A run on a database
 * that has the schema already must leave the dt tables alone: `ALTER COLUMN ... TYPE` drops the
 * planner statistics of the column even when the type does not change, after which a lookup of a
 * stored value in a large dtString scanned every value until the next autoanalyze.
 */
describe('applying the OneDB schema again', () => {
  let moduleRef: TestingModule | undefined;
  let databaseService: DatabaseService | undefined;

  beforeAll(async () => {
    configureOneDbTestEnv();
    // Fails, like every suite that needs PostgreSQL, when it is unreachable.
    await ensureOneDbTestDatabase();

    moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule],
    }).compile();

    const resolvedDatabaseService = moduleRef.get(DatabaseService);
    databaseService = resolvedDatabaseService;

    await ensureOneDbTestSchema(resolvedDatabaseService);
  });

  beforeEach(async () => {
    await resetOneDbTestData(databaseService!);
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('leaves the dt tables and the statistics of their values alone when the types are right', async () => {
    await databaseService!.query(
      `INSERT INTO "dtString" ("value")
       SELECT 'value ' || n FROM generate_series(1, 200) AS n`,
    );
    await databaseService!.query(asRole('onedb_owner', 'ANALYZE "dtString"'));
    const before = await fileNodes(databaseService!);
    const catalog = await catalogRows(databaseService!);
    expect(catalog).toHaveLength(DT_TABLES.length);
    expect(await hasValueStatistics(databaseService!, 'dtString')).toBe(true);

    await databaseService!.query(asRole('onedb_owner', schemaSql()));

    // No table is rewritten, no row of the catalog is written again, and the statistics of the column
    // are still there.
    expect(await fileNodes(databaseService!)).toEqual(before);
    expect(await catalogRows(databaseService!)).toEqual(catalog);
    expect(await hasValueStatistics(databaseService!, 'dtString')).toBe(true);
  });

  it('refuses a database from before ADR 0002, whose IRIs HD would read as strings, and leaves it as it was', async () => {
    const before = await catalogRows(databaseService!);
    const client = await connectAsSuperuser();
    try {
      // Everything in one transaction that is never committed, so that a stopped run leaves nothing behind.
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE onedb_owner');
      await client.query('DELETE FROM "dataTypes" WHERE "id" >= 14');
      await expect(client.query(schemaSql().replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, ''))).rejects.toMatchObject({
        message: 'This OneDB database is from before ADR 0002: its IRIs are not yet split from its strings',
        hint: expect.stringContaining('commit ae4abce') as unknown,
      });
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
    expect(await catalogRows(databaseService!)).toEqual(before);
  });

  it('fills the datatype catalog of an empty database', async () => {
    const client = await connectAsSuperuser();
    try {
      // In a schema of its own that is never committed: the tables of the file have no schema name.
      await client.query('BEGIN');
      await client.query('CREATE SCHEMA empty_database; SET LOCAL search_path TO empty_database');
      await client.query(schemaSql().replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, ''));
      const { rows } = await client.query<{ value: string }>('SELECT "value" FROM "dataTypes" ORDER BY "id"');
      expect(rows.map((row) => row.value)).toEqual(DT_TABLES);
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });
});

function schemaSql(): string {
  return readFileSync(join(process.cwd(), 'sql', 'OneDB Postgres.sql'), 'utf8');
}

/** The file node of every dt table, which a rewrite of the table changes. */
async function fileNodes(databaseService: DatabaseService): Promise<Record<string, string>> {
  const result = await databaseService.query<{ tableName: string; fileNode: string }>(
    `SELECT c.relname AS "tableName", c.relfilenode::text AS "fileNode"
     FROM pg_class c
     WHERE c.relname = ANY($1::text[])
       AND c.relnamespace = 'public'::regnamespace`,
    [DT_TABLES],
  );

  return Object.fromEntries(result.rows.map((row) => [row.tableName, row.fileNode]));
}

async function hasValueStatistics(
  databaseService: DatabaseService,
  tableName: string,
): Promise<boolean> {
  const result = await databaseService.query<{ present: number }>(
    `SELECT 1 AS present
     FROM pg_stats
     WHERE schemaname = 'public' AND tablename = $1 AND attname = 'value'`,
    [tableName],
  );

  return (result.rowCount ?? 0) > 0;
}

/** The rows of the datatype catalog, each with the transaction that last wrote it. */
async function catalogRows(databaseService: DatabaseService): Promise<string[]> {
  const result = await databaseService.query<{ row: string }>(
    `SELECT concat_ws(' ', "id", "value", xmin) AS "row" FROM "dataTypes" ORDER BY "id"`,
  );

  return result.rows.map((row) => row.row);
}
