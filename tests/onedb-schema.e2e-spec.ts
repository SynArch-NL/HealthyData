import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabaseReadiness,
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
 * `sql/OneDB Postgres.sql` is applied again to existing databases, by the Docker init, by this
 * test bootstrap, and by consuming applications on every start of their stacks. A run on a
 * database that has the schema already must leave the dt tables alone: `ALTER COLUMN ... TYPE`
 * drops the planner statistics of the column even when the type does not change, after which a
 * lookup of a stored value in a large dtString scanned every value until the next autoanalyze. A
 * column of another type must still be converted.
 */
describe('applying the OneDB schema again', () => {
  let moduleRef: TestingModule | undefined;
  let databaseService: DatabaseService | undefined;
  let suiteReady = false;

  // Vitest 4 offers no skip in beforeAll, so each test skips itself when PostgreSQL is unreachable.

  let unavailable: string | undefined;

  beforeEach(({ skip }) => {

    if (unavailable) skip(unavailable);

  });


  beforeAll(async () => {
    configureOneDbTestEnv();
    const readiness = await ensureOneDbTestDatabaseReadiness();

    if (!readiness.available) {
      unavailable = readiness.reason;
      return;
    }

    moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule],
    }).compile();

    const resolvedDatabaseService = moduleRef.get(DatabaseService);
    databaseService = resolvedDatabaseService;

    await ensureOneDbTestSchema(resolvedDatabaseService);
    await resetOneDbTestData(resolvedDatabaseService);
    suiteReady = true;
  });

  afterAll(async () => {
    if (suiteReady && databaseService) {
      // The schema puts back any value type that a test changed.
      await databaseService.query(schemaSql());
      await resetOneDbTestData(databaseService);
    }

    await moduleRef?.close();
  });

  it('leaves the dt tables and the statistics of their values alone when the types are right', async () => {
    if (!suiteReady || !databaseService) {
      return;
    }

    await databaseService.query(
      `INSERT INTO "dtString" ("value")
       SELECT 'value ' || n FROM generate_series(1, 200) AS n`,
    );
    await databaseService.query('ANALYZE "dtString"');
    const before = await fileNodes(databaseService);
    expect(await hasValueStatistics(databaseService, 'dtString')).toBe(true);

    await databaseService.query(schemaSql());

    // No table is rewritten, and the statistics of the column are still there.
    expect(await fileNodes(databaseService)).toEqual(before);
    expect(await hasValueStatistics(databaseService, 'dtString')).toBe(true);
  });

  it('still converts a value column of another type', async () => {
    if (!suiteReady || !databaseService) {
      return;
    }

    await databaseService.query('ALTER TABLE "dtInt" ALTER COLUMN "value" TYPE bigint');
    await databaseService.query('ALTER TABLE "dtDecimal" ALTER COLUMN "value" TYPE numeric(10, 2)');
    expect(await valueType(databaseService, 'dtInt')).toBe('bigint');
    expect(await valueType(databaseService, 'dtDecimal')).toBe('numeric(10,2)');

    await databaseService.query(schemaSql());

    expect(await valueType(databaseService, 'dtInt')).toBe('integer');
    expect(await valueType(databaseService, 'dtDecimal')).toBe('numeric');
    expect(await valueType(databaseService, 'dtTime')).toBe('time without time zone');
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

async function valueType(databaseService: DatabaseService, tableName: string): Promise<string> {
  const result = await databaseService.query<{ typeName: string }>(
    `SELECT format_type(a.atttypid, a.atttypmod) AS "typeName"
     FROM pg_attribute a
     WHERE a.attrelid = format('%I', $1::text)::regclass
       AND a.attname = 'value'
       AND NOT a.attisdropped`,
    [tableName],
  );

  return result.rows[0]?.typeName ?? '';
}
