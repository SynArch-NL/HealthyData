import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { schemaTables } from '../scripts/check-documents.mjs';
import { validationLock } from '../src/validation/shacl/core-dataset';
import {
  assertDisposableTestConnection,
  configureOneDbTestEnv,
  connectAsSuperuser,
  ensureOneDbTestDatabase,
} from './onedb-test-db';

// docs/operations/erasing-values.md (ADR 0008): the database owner erases a value that no triple
// uses, under the validation lock. This suite runs the statements of that document, as onedb_owner,
// with the table that `\set table` and the value that `\prompt` and `\bind` give them in psql.

const DOCUMENT = readFileSync(
  join(process.cwd(), 'docs', 'operations', 'erasing-values.md'),
  'utf8',
);

/** The `sql` blocks of the document's section whose heading starts with `heading`. */
function sqlBlocks(heading: string): string[] {
  const start = DOCUMENT.indexOf(`\n## ${heading}`);
  expect(start).toBeGreaterThan(-1);
  const end = DOCUMENT.indexOf('\n## ', start + 1);
  const section = DOCUMENT.slice(start, end === -1 ? undefined : end);
  return [...section.matchAll(/```sql\n([\s\S]*?)```/g)].map((match) => match[1] ?? '');
}

const [FIND_TRIPLES] = sqlBlocks('3. ');
const [ERASE] = sqlBlocks('4. ');
const [ANALYZE, REMOVE_STATISTICS] = sqlBlocks('5. ');
const BIND = /\n\\bind :value \\g\n$/;

/**
 * A block as psql runs it: the table in its place, and the statement that ends with `\bind :value
 * \g` apart from the statements before it, for its parameter.
 */
function asRun(client: Client, block: string, table: string): { before: string; bound: string } {
  expect(block).toMatch(BIND);
  const text = block
    .replace(BIND, '\n')
    .replaceAll(`:"table"`, client.escapeIdentifier(table))
    .replaceAll(`:'table'`, client.escapeLiteral(table));
  // No other variable, and the value only as the parameter.
  expect(text).not.toMatch(/(?<!:):['"]?[a-z]\w*/);
  const split = text.lastIndexOf(';') + 1;
  return { before: text.slice(0, split), bound: text.slice(split) };
}

describe('the erasure procedure of docs/operations/erasing-values.md', () => {
  let client: Client;

  /** Stores a value of `table` and its row in valueList, and returns the id of that row. */
  async function storeValue(table: 'dtString' | 'dtIri', value: string): Promise<string> {
    const stored = await client.query<{ id: string }>(
      `WITH "value" AS (
         INSERT INTO ${client.escapeIdentifier(table)} ("value") VALUES ($1) RETURNING "id"
       )
       INSERT INTO "valueList" ("dataTypeId", "valueId")
       SELECT (SELECT "id" FROM "dataTypes" WHERE "value" = $2), "id" FROM "value"
       RETURNING "id"`,
      [value, table],
    );
    return stored.rows[0]!.id;
  }

  async function storeTriple(subject: string, predicate: string, object: string): Promise<string> {
    const stored = await client.query<{ id: string }>(
      `INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") VALUES ($1, $2, $3)
       RETURNING "id"`,
      [subject, predicate, object],
    );
    return stored.rows[0]!.id;
  }

  async function count(statement: string, values: unknown[]): Promise<number> {
    const result = await client.query<{ count: string }>(statement, values);
    return Number(result.rows[0]?.count);
  }

  /** Runs the search of the triples that use a value, as onedb_owner. */
  async function findTriples(table: string, value: string): Promise<string[]> {
    const { before, bound } = asRun(client, FIND_TRIPLES!, table);
    expect(before.trim()).toBe('');
    await client.query('SET ROLE onedb_owner');
    try {
      return (await client.query<{ id: string }>(bound, [value])).rows.map((row) => row.id);
    } finally {
      await client.query('RESET ROLE');
    }
  }

  /** Runs the erasure as onedb_owner and commits, or rolls back on an error and returns its SQLSTATE. */
  async function erase(
    table: string,
    value: string,
  ): Promise<{ values: number; entries: number } | string> {
    const { before, bound } = asRun(client, ERASE!, table);
    await client.query('SET ROLE onedb_owner');
    try {
      await client.query(before);
      const result = await client.query<{ values: string; entries: string }>(bound, [value]);
      await client.query('COMMIT');
      return { values: Number(result.rows[0]?.values), entries: Number(result.rows[0]?.entries) };
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      return (error as { code?: string }).code ?? String(error);
    } finally {
      await client.query('RESET ROLE');
    }
  }

  /** Runs a block of step 5 with the table in its place, as `role`, and returns its last rows. */
  async function afterwards(block: string, role: string): Promise<Array<Record<string, unknown>>> {
    const text = block
      .replaceAll(`:"table"`, client.escapeIdentifier('dtString'))
      .replaceAll(`:'table'`, client.escapeLiteral('dtString'));
    expect(text).not.toMatch(/(?<!:):['"]?[a-z]\w*/);
    await client.query(`SET ROLE ${role}`);
    try {
      const results = await client.query(text);
      const last = Array.isArray(results) ? results.at(-1) : results;
      return (last as { rows: Array<Record<string, unknown>> }).rows;
    } finally {
      await client.query('RESET ROLE');
    }
  }

  /** Whether the planner statistics of dtString name `value`. */
  async function inStatistics(value: string): Promise<boolean> {
    const result = await client.query<{ found: boolean }>(
      `SELECT coalesce(bool_or(
         coalesce(most_common_vals::text, '') || coalesce(histogram_bounds::text, '') LIKE $1
       ), false) AS "found"
       FROM pg_stats WHERE schemaname = 'public' AND tablename = 'dtString'`,
      [`%${value}%`],
    );
    return result.rows[0]?.found ?? false;
  }

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    client = await connectAsSuperuser();
    // This client empties the tables: the guard checks its target.
    await assertDisposableTestConnection((statement) => client.query(statement));
  });

  beforeEach(async () => {
    const tables = schemaTables()
      .filter((table) => table !== 'dataTypes')
      .map((table) => client.escapeIdentifier(table));
    await client.query(`TRUNCATE TABLE ${tables.join(', ')} RESTART IDENTITY`);
  });

  afterAll(async () => {
    await client?.end();
  });

  it('has a statement to find the triples, one to erase the value under the validation lock, and one to analyze', () => {
    expect(FIND_TRIPLES).toBeDefined();
    expect(ERASE).toContain(`${validationLock};`);
    expect(ANALYZE).toContain('ANALYZE :"table";');
    expect(REMOVE_STATISTICS).toContain('pg_statistic');
  });

  it('finds the triples that use a value, and erases it only after they are gone', async () => {
    const subject = await storeValue('dtIri', 'https://example.org/erasure/subject');
    const predicate = await storeValue('dtIri', 'https://example.org/erasure/name');
    const name = await storeValue('dtString', 'Erasure Example');
    const other = await storeValue('dtString', 'Another Example');
    const triple = await storeTriple(subject, predicate, name);
    await storeTriple(subject, predicate, other);

    expect(await findTriples('dtString', 'Erasure Example')).toEqual([triple]);

    // A triple uses it: the foreign key of Triples refuses, and nothing is erased.
    expect(await erase('dtString', 'Erasure Example')).toBe('23503');
    expect(
      await count('SELECT count(*) FROM "dtString" WHERE "value" = $1', ['Erasure Example']),
    ).toBe(1);

    await client.query('DELETE FROM "Triples" WHERE "id" = $1', [triple]);
    expect(await erase('dtString', 'Erasure Example')).toEqual({ values: 1, entries: 1 });
    expect(
      await count('SELECT count(*) FROM "dtString" WHERE "value" = $1', ['Erasure Example']),
    ).toBe(0);
    expect(await count('SELECT count(*) FROM "valueList" WHERE "id" = $1', [name])).toBe(0);
    // The other values and their triple stay.
    expect(await count('SELECT count(*) FROM "valueList"', [])).toBe(3);
    expect(await count('SELECT count(*) FROM "Triples"', [])).toBe(1);

    // Nothing matches any more.
    expect(await erase('dtString', 'Erasure Example')).toEqual({ values: 0, entries: 0 });
  });

  it('erases a value with quotes and backslashes as typed, an IRI, and a language-tagged text in every language', async () => {
    const typed = `it's a \\t "quoted" \\x48 value`;
    await storeValue('dtString', typed);
    await storeValue('dtString', `it's a \t "quoted" H value`);
    await storeValue('dtIri', 'https://example.org/erasure/person');
    await client.query(`INSERT INTO "languageTags" ("value") VALUES ('en'), ('nl')`);
    await client.query(
      `INSERT INTO "dtLangString" ("value", "languageTagId")
       SELECT 'Erasure Example', "id" FROM "languageTags"`,
    );

    expect(await erase('dtString', typed)).toEqual({ values: 1, entries: 1 });
    expect(await count('SELECT count(*) FROM "dtString"', [])).toBe(1);
    expect(await erase('dtIri', 'https://example.org/erasure/person')).toEqual({
      values: 1,
      entries: 1,
    });
    expect(await erase('dtLangString', 'Erasure Example')).toEqual({ values: 2, entries: 0 });
    // The language tags stay: other values share them.
    expect(await count('SELECT count(*) FROM "languageTags"', [])).toBe(2);
  });

  it('takes the value out of the planner statistics with the analyze of step 5', async () => {
    for (let i = 0; i < 40; i += 1) await storeValue('dtString', `Erasure Filler ${i}`);
    await storeValue('dtString', 'Erasure Marker');
    await client.query('ANALYZE "dtString"');
    expect(await inStatistics('Erasure Marker')).toBe(true);

    expect(await erase('dtString', 'Erasure Marker')).toEqual({ values: 1, entries: 1 });
    expect(await inStatistics('Erasure Marker')).toBe(true);
    expect(await afterwards(ANALYZE!, 'onedb_owner')).toEqual([{ rows: '40' }]);
    expect(await inStatistics('Erasure Marker')).toBe(false);
  });

  it('has the superuser remove the statistics of a table that the erasure left empty', async () => {
    await storeValue('dtString', 'Erasure Marker A');
    await storeValue('dtString', 'Erasure Marker B');
    await client.query('ANALYZE "dtString"');
    expect(await inStatistics('Erasure Marker A')).toBe(true);

    expect(await erase('dtString', 'Erasure Marker A')).toEqual({ values: 1, entries: 1 });
    expect(await erase('dtString', 'Erasure Marker B')).toEqual({ values: 1, entries: 1 });
    // PostgreSQL keeps the statistics of a table that it finds empty.
    expect(await afterwards(ANALYZE!, 'onedb_owner')).toEqual([{ rows: '0' }]);
    expect(await inStatistics('Erasure Marker A')).toBe(true);
    // 42501: onedb_owner may not; the superuser (the user this suite logged in as) may.
    await expect(afterwards(REMOVE_STATISTICS!, 'onedb_owner')).rejects.toMatchObject({
      code: '42501',
    });
    await afterwards(REMOVE_STATISTICS!, 'none');
    expect(await inStatistics('Erasure Marker A')).toBe(false);
  });

  it('waits for the validation lock that the writes of HD hold', async () => {
    await storeValue('dtString', 'Erasure Example');
    const writer = await connectAsSuperuser();
    try {
      await writer.query('BEGIN');
      await writer.query(validationLock);
      await client.query(`SET lock_timeout = '200ms'`);
      // 55P03: lock_not_available.
      expect(await erase('dtString', 'Erasure Example')).toBe('55P03');
      await writer.query('ROLLBACK');
      expect(await erase('dtString', 'Erasure Example')).toEqual({ values: 1, entries: 1 });
    } finally {
      await client.query('RESET lock_timeout');
      await writer.end();
    }
  });
});
