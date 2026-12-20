import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseService, type QueryExecutor } from '../src/infrastructure/db/database.service';
import { resolveOneDbWriteMapping } from '../src/infrastructure/onedb-values/one-db-value.mapping';
import { CoreDatasetRepository } from '../src/validation/shacl/core-dataset';
import { asRole, resetOneDbTestData } from './onedb-test-db';
import { startTestApp } from './test-app.helper';
import { iri } from './triple-terms.helper';

/*
 * The fingerprint of the stored shapes (`CoreDatasetRepository.shapeFingerprint`), which every
 * incremental write and every `GET /validation/capabilities` reads (#271). It finds the terms of
 * the shapes by their IRIs and their triples through the indexes of `Triples`, and gives the
 * fingerprint that the query before it gave, which scanned `Triples`, for the shapes HD accepts.
 */

const EX = 'https://shape-fingerprint.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const OWL_IMPORTS = 'http://www.w3.org/2002/07/owl#imports';

/** The query of the fingerprint before #271: the SHACL terms by a `LIKE`, a scan of `Triples`. */
const EARLIER_QUERY = `WITH "terms" AS (
    SELECT "v"."id" FROM "valueList" AS "v" INNER JOIN "dtIri" AS "s" ON "s"."id" = "v"."valueId"
    WHERE "v"."dataTypeId" = $1 AND ("s"."value" LIKE $2 OR "s"."value" = ANY($3::text[])))
  SELECT count(*)::text AS "count", coalesce(max("t"."id"), 0)::text AS "max" FROM "Triples" AS "t"
  WHERE "t"."predicateId" IN (SELECT "id" FROM "terms") OR "t"."objectId" IN (SELECT "id" FROM "terms")`;
const IRI_DATA_TYPE = resolveOneDbWriteMapping({ type: 'uri', value: `${EX}x` }).mapping.dataTypeId;

type Term = { term: string };
const node = (name: string): Term => iri(name.startsWith('http') ? name : EX + name);
const literal = (value: string, datatype = `${XSD}string`): Term => ({
  term: `${JSON.stringify(value)}^^<${datatype}>`,
});
const triple = (s: string, p: string, o: Term) => ({
  subject: node(s),
  predicate: node(p),
  object: o,
});

/** The shapes of the e2e suites of incremental validation and of paths, with their lists. */
const SHAPES = [
  // A class constraint on the objects of a predicate (tests/core-incremental.e2e-spec.ts).
  [
    triple('S1', `${RDF}type`, node(`${SH}NodeShape`)),
    triple('S1', `${SH}targetSubjectsOf`, node('link')),
    triple('S1', `${SH}property`, node('P1')),
    triple('P1', `${SH}path`, node('link')),
    triple('P1', `${SH}class`, node('Person')),
  ],
  // A count, a datatype and a list of values (tests/incremental-orchestration.e2e-spec.ts).
  [
    triple('S2', `${RDF}type`, node(`${SH}NodeShape`)),
    triple('S2', `${SH}targetClass`, node('A')),
    triple('S2', `${SH}property`, node('P2')),
    triple('P2', `${SH}path`, node('name')),
    triple('P2', `${SH}minCount`, literal('1', `${XSD}integer`)),
    triple('P2', `${SH}datatype`, node(`${XSD}string`)),
    triple('P2', `${SH}in`, node('names1')),
    triple('names1', `${RDF}first`, literal('Ann')),
    triple('names1', `${RDF}rest`, node('names2')),
    triple('names2', `${RDF}first`, literal('Bob')),
    triple('names2', `${RDF}rest`, node(`${RDF}nil`)),
  ],
  // A sequence path that ends in an inverse step, a node kind and a severity
  // (tests/nested-paths.e2e-spec.ts).
  [
    triple('S3', `${RDF}type`, node(`${SH}NodeShape`)),
    triple('S3', `${SH}targetNode`, node('root')),
    triple('S3', `${SH}property`, node('P3')),
    triple('P3', `${SH}path`, node('sequence1')),
    triple('sequence1', `${RDF}first`, node('knows')),
    triple('sequence1', `${RDF}rest`, node('sequence2')),
    triple('sequence2', `${RDF}first`, node('inverse')),
    triple('sequence2', `${RDF}rest`, node(`${RDF}nil`)),
    triple('inverse', `${SH}inversePath`, node('knows')),
    triple('P3', `${SH}nodeKind`, node(`${SH}IRI`)),
    triple('P3', `${SH}severity`, node(`${SH}Warning`)),
  ],
  // A list of shapes, and a subclass (tests/validation/incremental-equivalence.spec.ts).
  [
    triple('S4', `${RDF}type`, node(`${SH}NodeShape`)),
    triple('S4', `${SH}targetClass`, node('B')),
    triple('S4', `${SH}or`, node('either1')),
    triple('either1', `${RDF}first`, node('O1')),
    triple('either1', `${RDF}rest`, node('either2')),
    triple('either2', `${RDF}first`, node('O2')),
    triple('either2', `${RDF}rest`, node(`${RDF}nil`)),
    triple('O1', `${SH}nodeKind`, node(`${SH}IRI`)),
    triple('O2', `${SH}nodeKind`, node(`${SH}Literal`)),
    triple('C', `${RDFS}subClassOf`, node('A')),
  ],
];
/** Data for the shapes, with an RDF list that holds a shape class, and a shape class as object. */
const DATA = [
  triple('a1', `${RDF}type`, node('C')),
  triple('a1', 'name', literal('Ann')),
  triple('x', 'link', node('p1')),
  triple('p1', `${RDF}type`, node('Person')),
  triple('root', 'knows', node('y')),
  triple('b1', `${RDF}type`, node('B')),
  triple('d', 'items', node('items1')),
  triple('items1', `${RDF}first`, node(`${SH}PropertyShape`)),
  triple('items1', `${RDF}rest`, node(`${RDF}nil`)),
  triple('doc', 'about', node(`${SH}NodeShape`)),
];

/** The nodes of a plan of `EXPLAIN (FORMAT JSON)`, nested plans included. */
type PlanNode = {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Plans?: PlanNode[];
};
const planNodes = (plan: PlanNode): PlanNode[] => [
  plan,
  ...(plan.Plans ?? []).flatMap((child) => planNodes(child)),
];

describe('The fingerprint of the stored shapes', () => {
  let app: NestFastifyApplication, db: DatabaseService, datasets: CoreDatasetRepository;

  beforeAll(async () => {
    const started = await startTestApp();
    ({ app, db } = started);
    datasets = started.module.get(CoreDatasetRepository);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    if (db) {
      // The statistics of the many triples below would otherwise stay with the emptied tables.
      await resetOneDbTestData(db);
      await db.query(asRole('onedb_owner', 'ANALYZE "dtIri", "valueList", "Triples"'));
    }
    await app?.close();
  });

  const write = async (items: object[]) => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: { mode: 'all-or-nothing', items },
    });
    expect(response.statusCode, response.body).toBe(201);
  };
  const earlier = async () => {
    const { rows } = await db.query<{ count: string; max: string }>(EARLIER_QUERY, [
      IRI_DATA_TYPE,
      `${SH}%`,
      [`${RDF}first`, `${RDF}rest`, `${RDFS}subClassOf`, OWL_IMPORTS],
    ]);
    return `${rows[0]!.count}:${rows[0]!.max}`;
  };
  /** The fingerprint as the capabilities route reads it and as a write does, in its transaction. */
  const fingerprints = async () => [
    await datasets.shapeFingerprint(),
    await db.transaction((executor) => datasets.shapeFingerprint(executor)),
  ];
  /** Deletes the triples of a subject with a predicate, as the API deletes a triple. */
  const deleteTriples = (subject: string, predicate: string) =>
    db.query(
      `DELETE FROM "Triples" WHERE "id" IN (SELECT "t"."id" FROM "Triples" AS "t"
         INNER JOIN "valueList" AS "sv" ON "sv"."id" = "t"."subjectId" AND "sv"."dataTypeId" = $3
         INNER JOIN "dtIri" AS "ss" ON "ss"."id" = "sv"."valueId"
         INNER JOIN "valueList" AS "pv" ON "pv"."id" = "t"."predicateId" AND "pv"."dataTypeId" = $3
         INNER JOIN "dtIri" AS "ps" ON "ps"."id" = "pv"."valueId"
         WHERE "ss"."value" = $1 AND "ps"."value" = $2)`,
      [EX + subject, predicate, IRI_DATA_TYPE],
    );

  it('gives the fingerprint of the earlier query for the same stored state', async () => {
    const states: string[] = [];
    const compare = async () => {
      const expected = await earlier();
      expect(await fingerprints()).toEqual([expected, expected]);
      states.push(expected);
    };
    await compare();
    for (const shape of SHAPES) {
      await write(shape);
      await compare();
    }
    await write(DATA);
    await compare();
    // A deletion of a triple of the shapes, and of one with a shape class as its object.
    await deleteTriples('S2', `${SH}targetClass`);
    await compare();
    await deleteTriples('doc', `${EX}about`);
    await compare();
    expect(states[0]).toBe('0:0');
    expect(new Set(states).size).toBe(states.length);
  });

  // The earlier query counted every IRI of the SHACL namespace. A term that decides no shape, such
  // as those of a validation report stored as data, no longer changes the fingerprint, so another
  // instance does not read the shapes again for it.
  it('leaves out the SHACL terms that decide no shape', async () => {
    await write(SHAPES[0]!);
    const before = await datasets.shapeFingerprint();
    expect(before).toBe(await earlier());
    await write([
      triple('report', `${RDF}type`, node(`${SH}ValidationReport`)),
      triple('report', `${SH}conforms`, literal('true', `${XSD}boolean`)),
    ]);
    expect(await fingerprints()).toEqual([before, before]);
    expect(await earlier()).not.toBe(before);
  });

  // The query plan depends on the statistics: ANALYZE first, as autovacuum does for a grown table.
  it('reads the terms and the triples through their indexes in a large store', async () => {
    for (const shape of SHAPES) await write(shape);
    await write(DATA);
    // 50,000 triples that are not shapes, between 50,001 nodes over five predicates. The checks of
    // their foreign keys take most of the time of this test.
    const iris = [
      ...Array.from({ length: 50_001 }, (_, i) => `${EX}node/${i}`),
      ...Array.from({ length: 5 }, (_, i) => `${EX}predicate/${i}`),
    ];
    const values = await db.query<{ id: string; value: string }>(
      'INSERT INTO "dtIri" ("value") SELECT unnest($1::text[]) RETURNING "id"::text, "value"',
      [iris],
    );
    const listed = await db.query<{ id: string; valueId: string }>(
      `INSERT INTO "valueList" ("dataTypeId", "valueId") SELECT $1, unnest($2::bigint[])
       RETURNING "id"::text, "valueId"::text`,
      [IRI_DATA_TYPE, values.rows.map((row) => row.id)],
    );
    const ofValue = new Map(listed.rows.map((row) => [row.valueId, row.id]));
    const id = new Map(values.rows.map((row) => [row.value, ofValue.get(row.id)!]));
    const rows = Array.from({ length: 50_000 }, (_, i) => i);
    await db.query(
      `INSERT INTO "Triples" ("subjectId", "predicateId", "objectId")
       SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::bigint[])`,
      [
        rows.map((i) => id.get(`${EX}node/${i}`)),
        rows.map((i) => id.get(`${EX}predicate/${i % 5}`)),
        rows.map((i) => id.get(`${EX}node/${i + 1}`)),
      ],
    );
    await db.query(asRole('onedb_owner', 'ANALYZE "dtIri", "valueList", "Triples"'));

    const statements: Array<[string, readonly unknown[]]> = [];
    const recorder: QueryExecutor = {
      query: (text, params = []) => {
        statements.push([text, params]);
        return db.query(text, params);
      },
    };
    expect(await datasets.shapeFingerprint(recorder)).toBe(await earlier());
    expect(statements.length).toBeGreaterThan(0);
    const nodes: PlanNode[] = [];
    for (const [text, params] of statements) {
      const { rows } = await db.query<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
        `EXPLAIN (FORMAT JSON) ${text}`,
        params,
      );
      nodes.push(...planNodes(rows[0]!['QUERY PLAN'][0]!.Plan));
    }
    expect(nodes.filter((plan) => plan['Node Type'] === 'Seq Scan')).toEqual([]);
    expect(nodes.map((plan) => plan['Index Name'])).toEqual(
      expect.arrayContaining(['ex_dtiri_value', 'idx_triples_predicateid', 'idx_triples_objectid']),
    );
  }, 60_000);
});
