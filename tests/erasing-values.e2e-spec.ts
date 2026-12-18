import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { schemaTables } from '../scripts/check-documents.mjs';
import {
  assertDisposableTestConnection,
  configureOneDbTestEnv,
  connectAsSuperuser,
  ensureOneDbTestDatabase,
} from './onedb-test-db';

// docs/operations/erasing-values.md (ADR 0008): the database owner erases a value that no triple
// uses, under the validation lock. This suite runs the statements of that document, as onedb_owner.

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

const [FIND_TRIPLES] = sqlBlocks('1. ');
const [ERASE] = sqlBlocks('3. ');

/** A block with the variables that `\set table` and `\set value` give it in psql. */
function withVariables(client: Client, block: string, table: string, value: string): string {
  const statement = block
    .replaceAll(`:"table"`, client.escapeIdentifier(table))
    .replaceAll(`:'table'`, client.escapeLiteral(table))
    .replaceAll(`:'value'`, client.escapeLiteral(value));
  expect(statement).not.toMatch(/:['"]\w+['"]/);
  return statement;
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

  /** Runs the erasure as onedb_owner and commits, or rolls back on an error and returns its SQLSTATE. */
  async function erase(
    table: string,
    value: string,
  ): Promise<{ values: number; entries: number } | string> {
    await client.query('SET ROLE onedb_owner');
    try {
      const results = await client.query(withVariables(client, ERASE!, table, value));
      const last = (Array.isArray(results) ? results.at(-1) : results) as {
        rows: Array<{ values: string; entries: string }>;
      };
      await client.query('COMMIT');
      return { values: Number(last.rows[0]?.values), entries: Number(last.rows[0]?.entries) };
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      return (error as { code?: string }).code ?? String(error);
    } finally {
      await client.query('RESET ROLE');
    }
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

  it('has one statement to find the triples and one to erase the value', () => {
    expect(FIND_TRIPLES).toBeDefined();
    expect(ERASE).toContain('pg_advisory_xact_lock(184702, 1)');
  });

  it('finds the triples that use a value, and erases it only after they are gone', async () => {
    const subject = await storeValue('dtIri', 'https://example.org/erasure/subject');
    const predicate = await storeValue('dtIri', 'https://example.org/erasure/name');
    const name = await storeValue('dtString', 'Erasure Example');
    const other = await storeValue('dtString', 'Another Example');
    const triple = await storeTriple(subject, predicate, name);
    await storeTriple(subject, predicate, other);

    await client.query('SET ROLE onedb_owner');
    const found = await client.query<{ id: string }>(
      withVariables(client, FIND_TRIPLES!, 'dtString', 'Erasure Example'),
    );
    await client.query('RESET ROLE');
    expect(found.rows.map((row) => row.id)).toEqual([triple]);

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

  it('erases an IRI and a language-tagged text in every language', async () => {
    await storeValue('dtIri', 'https://example.org/erasure/person');
    await client.query(`INSERT INTO "languageTags" ("value") VALUES ('en'), ('nl')`);
    await client.query(
      `INSERT INTO "dtLangString" ("value", "languageTagId")
       SELECT 'Erasure Example', "id" FROM "languageTags"`,
    );

    expect(await erase('dtIri', 'https://example.org/erasure/person')).toEqual({
      values: 1,
      entries: 1,
    });
    expect(await erase('dtLangString', 'Erasure Example')).toEqual({ values: 2, entries: 0 });
    // The language tags stay: other values share them.
    expect(await count('SELECT count(*) FROM "languageTags"', [])).toBe(2);
  });

  it('waits for the validation lock that the writes of HD hold', async () => {
    await storeValue('dtString', 'Erasure Example');
    const writer = await connectAsSuperuser();
    try {
      await writer.query('BEGIN');
      await writer.query('SELECT pg_advisory_xact_lock(184702, 1)');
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
