import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ConfigModule } from '../src/config/config.module';
import { isAbsoluteIri, isIriReference } from '../src/domain/lexical/uri';
import { DatabaseModule } from '../src/infrastructure/db/database.module';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

interface CountRow {
  count: string | number | bigint;
}

interface StoredIri {
  kind: 'IRI' | 'datatype IRI' | 'xsd:anyURI literal';
  value: string;
}

interface TableCounts {
  triples: number;
  valueList: number;
  dtString: number;
  dtBoolean: number;
  dtIri: number;
}

/**
 * Applies `sql/fixtures/*.sql` the way `npm run seed` does: file by file, in name order,
 * against the schema of `sql/OneDB Postgres.sql`. `tests/onedb-roles.e2e-spec.ts` runs the same
 * files as `onedb_api` and checks only that they succeed; this suite checks what they store.
 * They write SQL past the API's parsers, so it also checks that what they store follows the IRI
 * grammar of ADR 0009 (#245), which the API holds every other write to.
 */
describe('generic seed fixtures', () => {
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
    await resetOneDbTestData(resolvedDatabaseService);
    await applyFixtures(resolvedDatabaseService, listFixtureFiles());
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('stores every value and triple of the fixtures, and nothing more when they are applied again', async () => {
    // The exact numbers: a fixture leaves out a triple when it cannot find one of its values.
    const expected: TableCounts = {
      triples: 8,
      valueList: 14,
      dtString: 3,
      dtBoolean: 1,
      dtIri: 10,
    };
    expect(await readTableCounts(databaseService!)).toEqual(expected);

    await applyFixtures(databaseService!, listFixtureFiles());

    expect(await readTableCounts(databaseService!)).toEqual(expected);
  });

  it('stores only IRIs and xsd:anyURI literals that follow the IRI grammar (ADR 0009)', async () => {
    // Each IRI, datatype IRI and xsd:anyURI literal, whether a triple uses it or not.
    const stored = await databaseService!.query<StoredIri>(
      `SELECT 'IRI' AS "kind", "value" FROM "dtIri"
       UNION ALL
       SELECT 'datatype IRI', "value" FROM "literalDatatypes"
       UNION ALL
       SELECT 'xsd:anyURI literal', l."value"
       FROM "dtTypedLiteral" l
       JOIN "literalDatatypes" d ON d."id" = l."datatypeId"
       WHERE d."value" = 'http://www.w3.org/2001/XMLSchema#anyURI'`,
    );
    expect(stored.rows.length).toBeGreaterThan(0);

    const outside = stored.rows.filter(({ kind, value }) =>
      kind === 'xsd:anyURI literal' ? !isIriReference(value) : !isAbsoluteIri(value),
    );
    expect(outside).toEqual([]);
  });

  it('keeps every seeded value stored once', async () => {
    for (const tableName of ['dtString', 'dtBoolean', 'dtIri']) {
      const duplicates = await databaseService!.query<CountRow>(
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

    const orphans = await databaseService!.query<CountRow>(
      `SELECT COUNT(*) AS "count"
       FROM "valueList" vl
       LEFT JOIN "dtString" ds ON vl."dataTypeId" = 11 AND ds."id" = vl."valueId"
       LEFT JOIN "dtBoolean" db ON vl."dataTypeId" = 12 AND db."id" = vl."valueId"
       LEFT JOIN "dtIri" di ON vl."dataTypeId" = 14 AND di."id" = vl."valueId"
       WHERE ds."id" IS NULL
         AND db."id" IS NULL
         AND di."id" IS NULL`,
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

async function applyFixtures(
  databaseService: DatabaseService,
  fixtureFiles: string[],
): Promise<void> {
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
    dtIri: await count('dtIri'),
  };
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function toNumber(value: string | number | bigint | undefined): number {
  return value === undefined ? 0 : Number(value);
}
