import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { schemaTables } from '../scripts/check-documents.mjs';
import { isAbsoluteIri, isIriReference } from '../src/domain/lexical/uri';
import {
  assertDisposableTestConnection,
  configureOneDbTestEnv,
  connectAsSuperuser,
  ensureOneDbTestDatabase,
} from './onedb-test-db';

// docs/operations/terms-outside-the-iri-rules.md (ADR 0009): two queries list what HD stored before
// the IRI rules, or SQL outside the API, and the rules now refuse. This suite runs them as
// onedb_owner, and holds the second against the rule of src/domain/lexical/uri.ts.

const DOCUMENT = readFileSync(
  join(process.cwd(), 'docs', 'operations', 'terms-outside-the-iri-rules.md'),
  'utf8',
);

/** The `sql` block of the document's section whose heading starts with `heading`. */
function sqlBlock(heading: string): string {
  const start = DOCUMENT.indexOf(`\n## ${heading}`);
  expect(start).toBeGreaterThan(-1);
  const end = DOCUMENT.indexOf('\n## ', start + 1);
  const section = DOCUMENT.slice(start, end === -1 ? undefined : end);
  const blocks = [...section.matchAll(/```sql\n([\s\S]*?)```/g)].map((match) => match[1] ?? '');
  expect(blocks).toHaveLength(1);
  return blocks[0]!;
}

const LITERAL_POSITIONS = sqlBlock('Triples with a literal subject or predicate');
const OUTSIDE_THE_GRAMMAR = sqlBlock('Values outside the IRI grammar');
const ANY_URI = 'http://www.w3.org/2001/XMLSchema#anyURI';

/**
 * Text to compare the SQL with the rule: IRIs and relative references that the rule takes, and
 * text with each kind of character it refuses. PostgreSQL's text holds no U+0000.
 */
const CANDIDATES = [
  'https://example.org/a?b=c#d',
  'urn:a',
  'a:',
  'x:y:z',
  'http://é.org/ü',
  'http://[fe80::1%25eth0]',
  'http://a/%7e%7E',
  'urn:emoji:\u{1F600}',
  'urn:nbsp:\u00A0',
  '../a',
  '#x',
  '1abc:x',
  '-a:x',
  'https://example.org/x y',
  'Note: hi',
  'http://x\n',
  'http://x\t',
  'http://x\u0001',
  'http://x\u007F',
  'http://x\u0085',
  'http://x\u009F',
  'http://a/> <http://evil/',
  'http://a/<',
  'http://a/"b',
  'http://a/{b}',
  'http://a/|',
  'http://a/^b',
  'http://a/`b',
  'C:\\path',
  'http://a/%',
  'http://a/%4',
  'http://a/%zz',
  // Each character from U+0001 to U+00FF, so that both sides of each refused range are compared.
  ...Array.from({ length: 0xff }, (_, index) => `urn:a${String.fromCharCode(index + 1)}b`),
  // And each from U+2000 to U+206F and from U+0600 to U+061F, for the bidirectional formatting
  // characters and the line and paragraph separators (#238).
  ...Array.from({ length: 0x20 }, (_, index) => `urn:a${String.fromCharCode(0x600 + index)}b`),
  ...Array.from({ length: 0x70 }, (_, index) => `urn:a${String.fromCharCode(0x2000 + index)}b`),
];

describe('the queries of docs/operations/terms-outside-the-iri-rules.md', () => {
  let client: Client;

  /** Stores a value of `table` and its row in valueList, and returns the id of that row. */
  async function storeValue(table: string, value: string, datatype?: string): Promise<string> {
    const qualified = datatype !== undefined;
    const { rows } = await client.query<{ id: string }>(
      `WITH ${
        qualified
          ? `"datatype" AS (
               INSERT INTO "literalDatatypes" ("value") VALUES ($3)
               ON CONFLICT ("value") DO UPDATE SET "value" = EXCLUDED."value" RETURNING "id"
             ),`
          : ''
      } "value" AS (
         INSERT INTO ${client.escapeIdentifier(table)} ("value"${qualified ? ', "datatypeId"' : ''})
         ${qualified ? 'SELECT $1, "id" FROM "datatype"' : 'VALUES ($1)'} RETURNING "id"
       )
       INSERT INTO "valueList" ("dataTypeId", "valueId")
       SELECT (SELECT "id" FROM "dataTypes" WHERE "value" = $2), "id" FROM "value"
       RETURNING "id"::text AS "id"`,
      qualified ? [value, table, datatype] : [value, table],
    );
    return rows[0]!.id;
  }

  async function storeTriple(subject: string, predicate: string, object: string): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") VALUES ($1, $2, $3)
       RETURNING "id"::text AS "id"`,
      [subject, predicate, object],
    );
    return rows[0]!.id;
  }

  async function asOwner<T extends Record<string, unknown>>(statement: string): Promise<T[]> {
    await client.query('SET ROLE onedb_owner');
    try {
      return (await client.query<T>(statement)).rows;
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

  it('lists the triples whose subject or predicate is a literal, and no other', async () => {
    const iri = await storeValue('dtIri', 'https://example.org/s');
    const predicate = await storeValue('dtIri', 'https://example.org/p');
    const text = await storeValue('dtString', 'https://example.org/s');
    const number = await storeValue('dtInteger', '5');
    await storeTriple(iri, predicate, text);
    const literalSubject = await storeTriple(text, predicate, iri);
    const literalPredicate = await storeTriple(iri, number, text);
    const both = await storeTriple(number, text, iri);

    expect(await asOwner(LITERAL_POSITIONS)).toEqual([
      { tripleId: literalSubject, subjectTable: 'dtString', predicateTable: 'dtIri' },
      { tripleId: literalPredicate, subjectTable: 'dtIri', predicateTable: 'dtInteger' },
      { tripleId: both, subjectTable: 'dtInteger', predicateTable: 'dtString' },
    ]);
  });

  it('lists the IRIs, datatype IRIs and xsd:anyURI literals that the rule of uri.ts refuses', async () => {
    const expected: Array<{ kind: string; valueListId: string | null; value: string }> = [];
    for (const candidate of CANDIDATES) {
      const asIri = await storeValue('dtIri', candidate);
      if (!isAbsoluteIri(candidate))
        expected.push({ kind: 'IRI', valueListId: asIri, value: candidate });
      const asAnyUri = await storeValue('dtTypedLiteral', candidate, ANY_URI);
      if (!isIriReference(candidate))
        expected.push({ kind: 'xsd:anyURI literal', valueListId: asAnyUri, value: candidate });
      // A datatype IRI is listed with each literal of it; the literal itself is not listed as an
      // xsd:anyURI literal, as its datatype is another.
      const ofDatatype = await storeValue('dtTypedLiteral', 'a b', candidate);
      if (!isAbsoluteIri(candidate))
        expected.push({ kind: 'datatype IRI', valueListId: ofDatatype, value: candidate });
    }
    // An IRI that no triple uses any longer has no row in valueList.
    await client.query(`INSERT INTO "dtIri" ("value") VALUES ('urn:unused b')`);
    expected.push({ kind: 'IRI', valueListId: null, value: 'urn:unused b' });
    // A datatype IRI that no literal uses.
    await client.query(`INSERT INTO "literalDatatypes" ("value") VALUES ('urn:unused datatype')`);
    expected.push({ kind: 'datatype IRI', valueListId: null, value: 'urn:unused datatype' });

    const listed = await asOwner<{ kind: string; valueListId: string | null; value: string }>(
      OUTSIDE_THE_GRAMMAR,
    );
    const key = (row: { kind: string; value: string }) => `${row.kind}\u0000${row.value}`;
    expect(listed.map(key).sort()).toEqual(expected.map(key).sort());
    expect(new Map(listed.map((row) => [key(row), row.valueListId]))).toEqual(
      new Map(expected.map((row) => [key(row), row.valueListId])),
    );
    // Both lists of candidates hold text that the rule refuses, and text that it takes.
    expect(expected.filter((row) => row.kind === 'IRI').length).toBeGreaterThan(5);
    expect(expected.filter((row) => row.kind === 'IRI').length).toBeLessThan(CANDIDATES.length);
  });
});
