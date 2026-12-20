import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TestingModule } from '@nestjs/testing';
import type { Client } from 'pg';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ConfigModule } from '../src/config/config.module';
import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { ONE_DB_VALUE_MAPPINGS } from '../src/infrastructure/onedb-values/one-db-value.mapping';
import {
  asRole,
  assertDisposableTestConnection,
  configureOneDbTestEnv,
  connectAsSuperuser,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

/** The typed value tables, as the storage mapping derives them from the registry (#140). */
const DT_TABLES = ONE_DB_VALUE_MAPPINGS.map((mapping) => mapping.tableName);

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
      imports: [ConfigModule.forRoot(), DatabaseModule],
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

  it.each([
    [
      'of October, without row 14',
      'DELETE FROM "dataTypes" WHERE "id" >= 14',
      /commit ae4abce once, as onedb_owner/,
    ],
    [
      'of before 16 April, with another table as row 14',
      `UPDATE "dataTypes" SET "value" = 'dtNChar' WHERE "id" = 14`,
      /no version of this file converts/,
    ],
  ])(
    'refuses a database from before ADR 0002, whose IRIs HD would read as strings: one %s',
    async (_case, asBefore, hint) => {
      const client = await connectAsSuperuser();
      try {
        await assertDisposableTestConnection((sql) => client.query(sql));
        // Everything in one transaction that is never committed, so that a stopped run leaves nothing behind.
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE onedb_owner');
        await client.query(asBefore);
        await expect(client.query(schemaStatements())).rejects.toMatchObject({
          message:
            'This OneDB database is from before ADR 0002: its IRIs are not yet split from its strings',
          hint: expect.stringMatching(hint) as unknown,
        });
      } finally {
        await client.query('ROLLBACK');
        await client.end();
      }
    },
  );

  it('is one transaction, so that a refusal leaves the database as it was', () => {
    // At the start of a line and without more: other uses of END close a block or an expression.
    const transactionControl = schemaSql().match(
      /^(BEGIN|COMMIT|ROLLBACK|END|START TRANSACTION)\s*;/gim,
    );
    expect(transactionControl).toEqual(['BEGIN;', 'COMMIT;']);
    expect(
      schemaSql()
        .replace(/^--.*$/gm, '')
        .trim(),
    ).toMatch(/^BEGIN;[^]*\nCOMMIT;$/);
  });

  // The storage mapping gives each row of the registry and each term kind its table (#140): the
  // catalog and the tables of the schema file are the ones it names, with the column types it casts
  // its array parameters to.
  it('fills the datatype catalog of an empty database with the tables of the storage mapping', async () => {
    const client = await connectAsSuperuser();
    try {
      await assertDisposableTestConnection((sql) => client.query(sql));
      // In a schema of its own that is never committed: the tables of the file have no schema name.
      await client.query('BEGIN');
      await client.query('CREATE SCHEMA empty_database; SET LOCAL search_path TO empty_database');
      await client.query(schemaStatements());
      expect(await catalogOf(client)).toEqual(expectedCatalog());
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });

  it('has the catalog and the value columns of the storage mapping in the test database', async () => {
    const client = await connectAsSuperuser();
    try {
      expect(await catalogOf(client)).toEqual(expectedCatalog());
    } finally {
      await client.end();
    }
  });
});

/** Each table of the storage mapping: its row of the catalog, and the type of its value column. */
function expectedCatalog(): string[] {
  return ONE_DB_VALUE_MAPPINGS.map(
    (mapping) =>
      `${mapping.dataTypeId} ${mapping.dataType} ${mapping.tableName} ${mapping.columnType}`,
  );
}

/**
 * Each row of the `dataTypes` catalog in the schema of the search path, with its table and the
 * type of the table's value column, written as the storage mapping casts to it.
 */
async function catalogOf(client: Client): Promise<string[]> {
  const { rows } = await client.query<{ row: string }>(
    `SELECT concat_ws(' ', d."id", d."value", c.relname, t."name") AS "row"
     FROM "dataTypes" AS d
     LEFT JOIN pg_class AS c
       ON c.relname = d."value" AND c.relnamespace = to_regnamespace(current_schema())
     LEFT JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'value'
     LEFT JOIN LATERAL (
       SELECT CASE format_type(a.atttypid, NULL)
         WHEN 'time without time zone' THEN 'time'
         WHEN 'timestamp without time zone' THEN 'timestamp'
         ELSE format_type(a.atttypid, NULL)
       END AS "name"
     ) AS t ON true
     ORDER BY d."id"`,
  );
  return rows.map((row) => row.row);
}

function schemaSql(): string {
  return readFileSync(join(process.cwd(), 'sql', 'OneDB Postgres.sql'), 'utf8');
}

/** The schema file without its own transaction, for a test that rolls it back. */
function schemaStatements(): string {
  return schemaSql()
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '');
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
