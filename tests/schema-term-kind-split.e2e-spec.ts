import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { looksLikeAbsoluteUri } from '../src/domain/lexical/uri';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import { asRole, configureOneDbTestEnv, ensureOneDbTestDatabase, ensureOneDbTestSchema, resetOneDbTestData } from './onedb-test-db';

const schemaSql = () => readFileSync(join(process.cwd(), 'sql', 'OneDB Postgres.sql'), 'utf8');
const META = 'urn:healthydata:onedb:meta:';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

/**
 * A database as HD wrote it before ADR 0002: every IRI, string and xsd:anyURI literal in dtString
 * under data type 11, with annotation triples for the objects that storage would misread.
 */
const LEGACY_VALUES = [
  'https://ex.test/s', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type', 'https://ex.test/C', 'https://ex.test/label',
  'plain text', 'https://looks.test/like-an-iri', 'https://ex.test/link', 'https://ex.test/both', 'https://ex.test/same',
  'Note: looks like a scheme', 'http://www.w3.org/ns/shacl#NodeShape',
  `${META}triple:3:object`, `${META}triple:4:object`, `${META}triple:6:object`, `${META}triple:7:object`, `${META}triple:8:object`,
  `${META}rdf-term-kind`, `${META}rdf-term-kind:literal`, `${META}rdf-datatype`, `${XSD}string`, `${XSD}anyURI`,
];
/** [subject, predicate, object] by value; the ids of the Triples rows follow this order. */
const LEGACY_TRIPLES: Array<[string, string, string]> = [
  ['https://ex.test/s', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type', 'https://ex.test/C'],
  ['https://ex.test/s', 'https://ex.test/label', 'plain text'],
  ['https://ex.test/s', 'https://ex.test/label', 'https://looks.test/like-an-iri'],
  ['https://ex.test/s', 'https://ex.test/link', 'https://ex.test/both'],
  ['https://ex.test/both', 'https://ex.test/link', 'https://ex.test/same'],
  ['https://ex.test/s', 'https://ex.test/label', 'https://ex.test/same'],
  ['https://ex.test/s', 'https://ex.test/label', 'Note: looks like a scheme'],
  ['https://ex.test/s', 'https://ex.test/label', 'http://www.w3.org/ns/shacl#NodeShape'],
];
const annotation = (tripleId: number, datatype: string): Array<[string, string, string]> => [
  [`${META}triple:${tripleId}:object`, `${META}rdf-term-kind`, `${META}rdf-term-kind:literal`],
  [`${META}triple:${tripleId}:object`, `${META}rdf-datatype`, datatype],
];
const LEGACY_ANNOTATIONS = [
  ...annotation(3, `${XSD}string`), ...annotation(4, `${XSD}anyURI`), ...annotation(6, `${XSD}string`),
  ...annotation(7, `${XSD}string`), ...annotation(8, `${XSD}string`),
];

describe('the split of IRIs and typed literals from the strings (ADR 0002)', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    authenticateAsTestClient(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = module.get(DatabaseService);
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => { await resetOneDbTestData(db); });
  // A schema that a failed test leaves behind is completed by the bootstrap of the next file.
  afterAll(async () => { await app?.close(); });

  const counts = async () => (await db.query<{ table: string; count: string }>(
    `SELECT 'Triples' AS "table", count(*)::text AS "count" FROM "Triples"
     UNION ALL SELECT 'valueList:' || "dataTypeId", count(*)::text FROM "valueList" GROUP BY "dataTypeId"
     UNION ALL SELECT 'dtString', count(*)::text FROM "dtString"
     UNION ALL SELECT 'dtIri', count(*)::text FROM "dtIri"
     UNION ALL SELECT 'dtTypedLiteral', count(*)::text FROM "dtTypedLiteral"
     ORDER BY 1`,
  )).rows.map((row) => `${row.table}=${row.count}`).join(' ');
  const valueListId = async (value: string, dataTypeId: number) => (await db.query<{ id: string }>(
    `SELECT v."id"::text AS "id" FROM "valueList" AS v INNER JOIN ${dataTypeId === 14 ? '"dtIri"' : '"dtString"'} AS s ON s."id" = v."valueId"
     WHERE v."dataTypeId" = $1 AND s."value" = $2`,
    [dataTypeId, value],
  )).rows[0]?.id;

  it('moves the IRIs and anyURI literals of an older database to their tables, once', async () => {
    await db.query('INSERT INTO "dtString" ("value") SELECT unnest($1::text[])', [LEGACY_VALUES]);
    await db.query('INSERT INTO "valueList" ("dataTypeId", "valueId") SELECT 11, "id" FROM "dtString"');
    const ids = new Map((await db.query<{ id: string; value: string }>(
      'SELECT v."id"::text AS "id", s."value" FROM "valueList" AS v INNER JOIN "dtString" AS s ON s."id" = v."valueId"',
    )).rows.map((row) => [row.value, row.id]));
    for (const [subject, predicate, object] of [...LEGACY_TRIPLES, ...LEGACY_ANNOTATIONS]) {
      await db.query('INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") VALUES ($1, $2, $3)', [ids.get(subject), ids.get(predicate), ids.get(object)]);
    }
    const subjectId = ids.get('https://ex.test/s')!;
    // The catalog row of dtIri marks a split database; without it the schema splits on its next run.
    await db.query(asRole('onedb_owner', 'DELETE FROM "dataTypes" WHERE "id" = 14'));

    await db.query(asRole('onedb_owner', schemaSql()));

    // 8 data triples; 21 - 10 annotation values = 11 string-table values, of which 7 IRIs, 1 anyURI
    // (https://ex.test/both, also an IRI), and 5 strings; the annotation triples are gone.
    expect(await counts()).toBe('Triples=8 dtIri=7 dtString=5 dtTypedLiteral=1 valueList:11=5 valueList:14=7 valueList:15=1');
    // A value used as an IRI only keeps its valueList id.
    expect(await valueListId('https://ex.test/s', 14)).toBe(subjectId);
    expect((await db.query<{ value: string }>('SELECT "value" FROM "dtString" ORDER BY "id"')).rows.map((row) => row.value))
      .toEqual(['plain text', 'https://looks.test/like-an-iri', 'https://ex.test/same', 'Note: looks like a scheme', 'http://www.w3.org/ns/shacl#NodeShape']);

    const read = async (subject: string) => (await app.inject({ method: 'GET', url: '/triples', query: { subjectType: 'uri', subjectValue: subject } })).json().items
      .map((item: { object: { rdfTerm: string; dataType: string } }) => `${item.object.dataType} ${item.object.rdfTerm}`);
    expect(await read('https://ex.test/s')).toEqual([
      'dtIri <https://ex.test/C>',
      'dtString "plain text"',
      'dtString "https://looks.test/like-an-iri"',
      'dtTypedLiteral "https://ex.test/both"^^xsd:anyURI',
      'dtString "https://ex.test/same"',
      'dtString "Note: looks like a scheme"',
      'dtString "http://www.w3.org/ns/shacl#NodeShape"',
    ]);
    expect(await read('https://ex.test/both')).toEqual(['dtIri <https://ex.test/same>']);
    // A string literal that names a SHACL IRI does not make its subject a shape (shapes:write).
    expect((await app.inject({ method: 'GET', url: '/triples', query: { subjectType: 'uri', subjectValue: 'https://ex.test/s', predicateType: 'uri', predicateValue: 'https://ex.test/label', objectType: 'string', objectValue: 'http://www.w3.org/ns/shacl#NodeShape' } })).json().items).toHaveLength(1);
    expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json().valid).toBe(true);

    // The split ran once: applying the schema again changes nothing.
    const after = await counts();
    await db.query(asRole('onedb_owner', schemaSql()));
    expect(await counts()).toBe(after);
  });

  it('repairs duplicates in a database from before the split without the tables it lacks', async () => {
    const repair = readFileSync(join(process.cwd(), 'sql', 'OneDB Deduplicate Existing Values.sql'), 'utf8');
    // A database from before ADR 0002 has no dtIri, and one with duplicates lacks the constraints
    // that would refuse them; the repair script runs before the schema adds both.
    await db.query(asRole('onedb_owner', `DROP TABLE "dtIri";
      ALTER TABLE "dtString" DROP CONSTRAINT ex_dtstring_value;
      ALTER TABLE "valueList" DROP CONSTRAINT uq_valuelist_datatype_valueid;
      ALTER TABLE "Triples" DROP CONSTRAINT uq_triples_subject_predicate_object`));
    try {
      await db.query(`INSERT INTO "dtString" ("id", "value") VALUES (1, 's'), (2, 'p'), (3, 'o'), (4, 's'), (5, 'p'), (6, 'o'), (7, 'once')`);
      // 18 refers to the same row as 17 does: a duplicate reference without a duplicate value.
      await db.query(`INSERT INTO "valueList" ("id", "dataTypeId", "valueId") VALUES (11, 11, 1), (12, 11, 2), (13, 11, 3), (14, 11, 4), (15, 11, 5), (16, 11, 6), (17, 11, 7), (18, 11, 7)`);
      // 22 is 21 in other ids; 23 has a duplicate in each position and no triple like it.
      await db.query(`INSERT INTO "Triples" ("id", "subjectId", "predicateId", "objectId") VALUES (21, 11, 12, 13), (22, 14, 15, 16), (23, 16, 15, 18)`);

      await db.query(asRole('onedb_owner', repair));

      const rows = async (sql: string) => (await db.query<{ row: string }>(sql)).rows.map(({ row }) => row);
      expect(await rows(`SELECT concat_ws(' ', "id", "value") AS "row" FROM "dtString" ORDER BY "id"`)).toEqual(['1 s', '2 p', '3 o', '7 once']);
      expect(await rows(`SELECT concat_ws(' ', "id", "valueId") AS "row" FROM "valueList" ORDER BY "id"`)).toEqual(['11 1', '12 2', '13 3', '17 7']);
      expect(await rows(`SELECT concat_ws(' ', "id", "subjectId", "predicateId", "objectId") AS "row" FROM "Triples" ORDER BY "id"`)).toEqual(['21 11 12 13', '23 13 12 17']);

      // Without duplicates, the schema adds its constraints and the table.
      await db.query(asRole('onedb_owner', schemaSql()));
      expect(await rows(`SELECT to_regclass('"dtIri"')::text AS "row"`)).toEqual(['"dtIri"']);
    } finally {
      // Emptied first: the schema would fail on a duplicate that the repair left, and hide which one.
      await db.query(asRole('onedb_owner', 'TRUNCATE "Triples", "valueList", "dtString"'));
      await db.query(asRole('onedb_owner', schemaSql()));
    }
  });

  it('judges absolute IRIs as the API does, with the function the split uses', async () => {
    const definition = schemaSql().match(/CREATE FUNCTION pg_temp\.onedb_looks_like_iri[\s\S]*?\$iri\$;/)?.[0];
    expect(definition).toBeDefined();
    const corpus = [
      'http://x', 'https://example.org/path?q=1#f', 'HTTP://EXAMPLE.ORG', 'http:foo', 'http:/foo', 'ftp:h', 'ws://h', 'wss://h:443/x',
      'http://user:pw@h/', 'http://h:', 'http://1.2.3.4', 'http://[::1]', 'http://[::1]:8080/', 'http://exa_mple.org', 'http://a..b',
      'http://é.org', 'https://example.org/x y', 'http://x ', ' http://x', 'file://', 'file:///tmp/x', 'mailto:x', 'mailto:', 'urn:a', 'a:',
      'urn:healthydata:onedb:meta:x', 'tel:+31', 'data:text/plain,hi', 'x:y:z', 'Tijd: 13:45', 'Note: hi', 'Error: something went wrong',
      'javascript:alert(1)', 'about:blank', 'C:\\path',
      // Hosts that the WHATWG parser accepts: IPv4 in its short, hexadecimal and octal forms, a trailing dot,
      // an IPv4-mapped IPv6 address, a port with leading zeros, a label that only looks numeric.
      'http://1.2.3', 'http://0x7f.1', 'http://127.1', 'http://1.2.3.4.', 'http://[::ffff:1.2.3.4]', 'http://012.1.1.1', 'http://0x.1',
      'http://0x', 'http://4294967295', 'http://1.2.65535', 'http://1.a', 'http://h:0000080', 'http://[::1]:80', 'http://1.2.3.4:',
      'http://exa%41mple.org',
      // Not IRIs.
      '', 'abc', '13:45:00', '2026-04-15T13:45:00Z', 'key=value', '1abc:x', 'http:', 'http://', 'https://exa mple.org', 'https://[bad',
      'https://example.org:abc', 'https://example.org:99999', 'http://a:b:c', 'http://exa<mple.org', 'http://exa|mple.org',
      // Hosts that the WHATWG parser rejects: an invalid IPv4 address when the last label is a number, an invalid
      // IPv6 address, a port that does not fit a number.
      'http://999.999.999.999', 'http://[::::]', 'http://h:999999999999999999999999', 'http://1.2.3.4.5', 'http://12345678901',
      'http://08.1.1.1', 'http://1.2.3.256', 'http://[1.2.3.4]', 'http://1..2', 'http://4294967296', 'http://1.2.65536', 'http://a.1',
      'http://a.0x1', 'http://[fe80::1%25eth0]',
    ];
    await db.transaction(async (executor) => {
      await executor.query(definition!);
      for (const candidate of corpus) {
        const { rows } = await executor.query<{ iri: boolean }>('SELECT pg_temp.onedb_looks_like_iri($1) AS "iri"', [candidate]);
        expect({ candidate, iri: rows[0]?.iri }).toEqual({ candidate, iri: looksLikeAbsoluteUri(candidate) });
      }
      await executor.query('DROP FUNCTION pg_temp.onedb_looks_like_iri(text)');
    });
  });
});
