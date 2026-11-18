import { readdirSync, readFileSync } from 'node:fs';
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

interface CountRow {
  count: string | number | bigint;
}

interface TableCounts {
  triples: number;
  valueList: number;
  dtString: number;
  dtBoolean: number;
}

/**
 * Applies `sql/fixtures/*.sql` the way `npm run seed` does: file by file, in name order,
 * against the schema of `sql/OneDB Postgres.sql`. The seed runs on every container start, but
 * no other suite exercised it, so a fixture that stopped matching the schema (for example an
 * `ON CONFLICT` target that no longer names a unique constraint) only surfaced in a stack.
 */
describe('generic seed fixtures', () => {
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
      await resetOneDbTestData(databaseService);
    }

    await moduleRef?.close();
  });

  it('applies every fixture file against the current schema and stays idempotent', async () => {
    if (!suiteReady || !databaseService) {
      return;
    }

    const fixtureFiles = listFixtureFiles();
    expect(fixtureFiles.length).toBeGreaterThan(0);

    await applyFixtures(databaseService, fixtureFiles);
    const afterFirstRun = await readTableCounts(databaseService);

    expect(afterFirstRun.triples).toBeGreaterThan(0);
    expect(afterFirstRun.valueList).toBeGreaterThan(0);
    expect(afterFirstRun.dtString).toBeGreaterThan(0);
    expect(afterFirstRun.dtBoolean).toBeGreaterThan(0);

    await applyFixtures(databaseService, fixtureFiles);
    const afterSecondRun = await readTableCounts(databaseService);

    expect(afterSecondRun).toEqual(afterFirstRun);
  });

  it('keeps every seeded value stored once', async () => {
    if (!suiteReady || !databaseService) {
      return;
    }

    for (const tableName of ['dtString', 'dtBoolean']) {
      const duplicates = await databaseService.query<CountRow>(
        `SELECT COUNT(*) AS "count"
         FROM (
           SELECT "value"
           FROM ${quoteIdentifier(tableName)}
           GROUP BY "value"
           HAVING COUNT(*) > 1
         ) duplicated_values`,
      );

      expect(toNumber(duplicates.rows[0]?.count), `${tableName} has duplicate values`).toBe(0);
    }

    const orphans = await databaseService.query<CountRow>(
      `SELECT COUNT(*) AS "count"
       FROM "valueList" vl
       LEFT JOIN "dtString" ds ON vl."dataTypeId" = 11 AND ds."id" = vl."valueId"
       LEFT JOIN "dtBoolean" db ON vl."dataTypeId" = 12 AND db."id" = vl."valueId"
       WHERE vl."dataTypeId" IN (11, 12)
         AND ds."id" IS NULL
         AND db."id" IS NULL`,
    );

    expect(toNumber(orphans.rows[0]?.count), 'valueList rows without a stored value').toBe(0);
  });
});

function listFixtureFiles(): string[] {
  const fixturesDirectory = join(process.cwd(), 'sql', 'fixtures');

  return readdirSync(fixturesDirectory)
    .filter((fileName) => fileName.endsWith('.sql'))
    .sort((left, right) => left.localeCompare(right))
    .map((fileName) => join(fixturesDirectory, fileName));
}

async function applyFixtures(databaseService: DatabaseService, fixtureFiles: string[]): Promise<void> {
  for (const fixtureFile of fixtureFiles) {
    await databaseService.query(readFileSync(fixtureFile, 'utf8'));
  }
}

async function readTableCounts(databaseService: DatabaseService): Promise<TableCounts> {
  const count = async (tableName: string): Promise<number> => {
    const result = await databaseService.query<CountRow>(
      `SELECT COUNT(*) AS "count" FROM ${quoteIdentifier(tableName)}`,
    );

    return toNumber(result.rows[0]?.count);
  };

  return {
    triples: await count('Triples'),
    valueList: await count('valueList'),
    dtString: await count('dtString'),
    dtBoolean: await count('dtBoolean'),
  };
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function toNumber(value: string | number | bigint | undefined): number {
  return value === undefined ? 0 : Number(value);
}
