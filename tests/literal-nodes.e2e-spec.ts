import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DatabaseService } from '../src/infrastructure/db/database.service';
import { CoreDatasetRepository, type CoreTerm } from '../src/validation/shacl/core-dataset';
import { asRole, resetOneDbTestData } from './onedb-test-db';
import {
  storeIriBelowTheMapping,
  storeTripleBelowTheApi,
  type TermBelowTheApi,
} from './stored-triples.helper';
import { startTestApp } from './test-app.helper';
import { iri } from './triple-terms.helper';

const EX = 'https://literal-nodes.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const term = (value: string) => ({ term: value });
const triple = (s: string, p: string, object: object) => ({
  subject: iri(s),
  predicate: iri(p),
  object,
});

// A literal is a node like an IRI, and a literal and an IRI of the same spelling are two nodes (#124).
// Both validation modes must agree, for a written dataset and for a dry run.
describe.each([false, true])('Literals as nodes, with incremental validation %s', (incremental) => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let datasets: CoreDatasetRepository;
  const post = (payload: object) => app.inject({ method: 'POST', url: '/triples', payload });
  const batch = (items: object[]) =>
    app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: { mode: 'all-or-nothing', items },
    });
  const transaction = (payload: object) =>
    app.inject({ method: 'POST', url: '/triples/transaction', payload });
  const audit = async () =>
    (await app.inject({ method: 'POST', url: '/validation/dataset' })).json() as { valid: boolean };

  beforeAll(async () => {
    process.env.SHACL_INCREMENTAL_VALIDATION = String(incremental);
    const started = await startTestApp();
    ({ app, db } = started);
    datasets = started.module.get(CoreDatasetRepository);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
    delete process.env.SHACL_INCREMENTAL_VALIDATION;
  });

  it('refuses a literal object target that violates its shape, written and in a dry run (the steps of the issue)', async () => {
    expect(
      (
        await batch([
          triple(`${EX}S`, `${RDF}type`, iri(`${SH}NodeShape`)),
          triple(`${EX}S`, `${SH}targetObjectsOf`, iri(`${EX}email`)),
          triple(`${EX}S`, `${SH}pattern`, term('"@"')),
        ])
      ).statusCode,
    ).toBe(201);
    expect((await post(triple(`${EX}a`, `${EX}email`, term('"a@example.org"')))).statusCode).toBe(
      201,
    );
    const invalid = triple(`${EX}b`, `${EX}email`, term('"not-an-address"'));
    const written = await post(invalid);
    expect(written.statusCode, written.body).toBe(400);
    expect(written.json().errors).toEqual([
      expect.objectContaining({ code: 'PatternViolation', focusNode: 'not-an-address' }),
    ]);
    const dryRun = await transaction({ deleteTripleIds: [], insert: [invalid], dryRun: true });
    expect(dryRun.json().validation).toMatchObject({
      valid: false,
      errors: [expect.objectContaining({ code: 'PatternViolation' })],
    });
    expect(await audit()).toMatchObject({ valid: true });
  });

  it('refuses a literal id that another item has (the uniqueness idiom)', async () => {
    // sh:path (ex:id [sh:inversePath ex:id]), with the list and path nodes stored under IRIs.
    expect(
      (
        await batch([
          triple(`${EX}S`, `${RDF}type`, iri(`${SH}NodeShape`)),
          triple(`${EX}S`, `${SH}targetClass`, iri(`${EX}Item`)),
          triple(`${EX}S`, `${SH}property`, iri(`${EX}P`)),
          triple(`${EX}P`, `${SH}path`, iri(`${EX}l1`)),
          triple(`${EX}P`, `${SH}maxCount`, term('"1"^^xsd:integer')),
          triple(`${EX}l1`, `${RDF}first`, iri(`${EX}id`)),
          triple(`${EX}l1`, `${RDF}rest`, iri(`${EX}l2`)),
          triple(`${EX}l2`, `${RDF}first`, iri(`${EX}inverse`)),
          triple(`${EX}l2`, `${RDF}rest`, iri(`${RDF}nil`)),
          triple(`${EX}inverse`, `${SH}inversePath`, iri(`${EX}id`)),
        ])
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await batch([
          triple(`${EX}a`, `${RDF}type`, iri(`${EX}Item`)),
          triple(`${EX}a`, `${EX}id`, term('"1"')),
          triple(`${EX}b`, `${RDF}type`, iri(`${EX}Item`)),
          triple(`${EX}c`, `${RDF}type`, iri(`${EX}Item`)),
          triple(`${EX}c`, `${EX}id`, iri(`${EX}one`)),
        ])
      ).statusCode,
    ).toBe(201);
    const duplicate = triple(`${EX}b`, `${EX}id`, term('"1"'));
    const written = await post(duplicate);
    expect(written.statusCode, written.body).toBe(400);
    expect(
      written
        .json()
        .errors.map((error: { focusNode: string }) => error.focusNode)
        .sort(),
    ).toEqual([`${EX}a`, `${EX}b`]);
    expect((await batch([duplicate])).statusCode).toBe(400);
    expect(
      (await transaction({ deleteTripleIds: [], insert: [duplicate], dryRun: true })).json()
        .validation.valid,
    ).toBe(false);
    // A literal of another datatype is another id, and so is a literal that spells another item's IRI id.
    expect((await post(triple(`${EX}b`, `${EX}id`, term('"1"^^xsd:integer')))).statusCode).toBe(
      201,
    );
    expect((await post(triple(`${EX}d`, `${EX}id`, term(`"${EX}one"`)))).statusCode).toBe(201);
    expect(await audit()).toMatchObject({ valid: true });
  });

  it('treats a literal that spells a SHACL class as data', async () => {
    expect(
      (
        await batch([
          triple(`${EX}S`, `${RDF}type`, iri(`${SH}NodeShape`)),
          triple(`${EX}S`, `${SH}targetClass`, iri(`${EX}A`)),
          triple(`${EX}S`, `${SH}node`, iri(`${EX}T`)),
          triple(`${EX}T`, `${SH}nodeKind`, iri(`${SH}IRI`)),
        ])
      ).statusCode,
    ).toBe(201);
    for (const cls of ['SPARQLConstraint', 'PropertyShape', 'NodeShape']) {
      const typed = triple(`${EX}x`, `${RDF}type`, term(JSON.stringify(SH + cls)));
      expect(
        (await transaction({ deleteTripleIds: [], insert: [typed], dryRun: true })).json()
          .validation,
      ).toMatchObject({ valid: true });
      expect((await post(typed)).statusCode).toBe(201);
    }
    // On a shape that another shape names, without the path that a property shape would need.
    expect(
      (await post(triple(`${EX}T`, `${RDF}type`, term(JSON.stringify(`${SH}PropertyShape`)))))
        .statusCode,
    ).toBe(201);
    expect(await audit()).toMatchObject({ valid: true });
    // Later writes still pass, a shape write that validates in full among them.
    expect((await post(triple(`${EX}S`, `${SH}targetClass`, iri(`${EX}B`)))).statusCode).toBe(201);
    expect((await post(triple(`${EX}a`, `${RDF}type`, iri(`${EX}A`)))).statusCode).toBe(201);
    // The IRI of the class is still refused.
    expect(
      (await post(triple(`${EX}y`, `${RDF}type`, iri(`${SH}SPARQLConstraint`)))).statusCode,
    ).toBe(400);
  });

  // ADR 0009: a subject and a predicate are IRIs, on every write route; only the object can be a
  // literal. The requests of issue #123 first.
  it('refuses a literal subject or predicate on every write route', async () => {
    const message = (position: string) =>
      `${position} must be an IRI; only the object of a triple can be a literal`;
    const literalSubject = {
      subject: { type: 'string', value: 'abc' },
      predicate: iri(`${EX}p`),
      object: term('"a"'),
    };
    const literalPredicate = { subject: iri(`${EX}s`), predicate: term('5'), object: term('"a"') };
    const languageSubject = {
      subject: term('"Hallo"@nl'),
      predicate: iri(`${EX}p`),
      object: term('"a"'),
    };
    for (const [body, position] of [
      [literalSubject, 'subject'],
      [literalPredicate, 'predicate'],
      [languageSubject, 'subject'],
    ] as const) {
      const single = await post(body);
      expect(single.statusCode, single.body).toBe(400);
      expect(single.json().message).toBe(message(position));
      expect((await batch([triple(`${EX}s`, `${EX}p`, term('"b"')), body])).statusCode).toBe(400);
      for (const dryRun of [true, false]) {
        const response = await transaction({ deleteTripleIds: [], insert: [body], dryRun });
        expect(response.statusCode, response.body).toBe(400);
        expect(response.json().message).toBe(message(position));
      }
    }
    const bestEffort = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'best-effort',
        items: [triple(`${EX}s`, `${EX}p`, term('"b"')), literalPredicate],
      },
    });
    expect(bestEffort.json().items).toMatchObject([
      { index: 0, success: true },
      { index: 1, success: false, error: { statusCode: 400, message: message('predicate') } },
    ]);
    expect(await datasets.read(db)).toHaveLength(1);
  });

  // ADR 0009, decision 4: what an older HD stored outside the rules stays readable, is validated as
  // it is, and can be deleted.
  it('reads, validates and deletes an IRI stored outside the grammar and a literal predicate', async () => {
    const stored = 'http://a/> <http://p> ?o . ?s ?q ?r } #';
    const outside = await storeIriBelowTheMapping(app, stored);
    const asSubject = await storeTripleBelowTheApi(
      app,
      outside,
      { type: 'uri', value: `${EX}p` },
      { type: 'string', value: 'a' },
    );
    const asObject = await storeTripleBelowTheApi(
      app,
      { type: 'uri', value: `${EX}s` },
      { type: 'uri', value: `${EX}p` },
      outside,
    );
    const literalPredicate = await storeTripleBelowTheApi(
      app,
      { type: 'uri', value: `${EX}s` },
      { type: 'integer', value: '5' },
      { type: 'string', value: 'b' },
    );
    const read = await app.inject({ method: 'GET', url: `/triples/${asSubject}` });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().subject).toEqual({
      valueListId: read.json().subjectValueListId,
      dataTypeId: 14,
      dataType: 'dtIri',
      rawValue: stored,
      rdfTermType: 'iri',
      rdfTerm: '<http://a/%3E%20%3Chttp://p%3E%20?o%20.%20?s%20?q%20?r%20%7D%20#>',
    });
    const predicate = await app.inject({ method: 'GET', url: `/triples/${literalPredicate}` });
    expect(predicate.json().predicate).toEqual({
      valueListId: predicate.json().predicateValueListId,
      dataTypeId: 5,
      dataType: 'dtInteger',
      rawValue: '5',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:integer',
      rdfTerm: '5',
    });
    expect(await audit()).toMatchObject({ valid: true });
    const deletion = { deleteTripleIds: [asSubject, asObject, literalPredicate], insert: [] };
    const dryRun = await transaction({ ...deletion, dryRun: true });
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    const commit = await transaction({
      ...deletion,
      dryRun: false,
      expectedStateHash: dryRun.json().expectedStateHash,
    });
    expect(commit.statusCode, commit.body).toBe(200);
    expect(await datasets.read(db)).toEqual([]);
  });

  it('hashes the triples of a literal subject stored before the rule, so a stale dry run answers 409', async () => {
    const literal = { type: 'string', value: `${EX}s` } as const;
    const stored = await storeTripleBelowTheApi(
      app,
      literal,
      { type: 'uri', value: `${EX}p` },
      { type: 'string', value: 'a' },
    );
    const other = await storeTripleBelowTheApi(
      app,
      literal,
      { type: 'uri', value: `${EX}q` },
      { type: 'string', value: 'b' },
    );
    const deletion = { deleteTripleIds: [stored], insert: [] };
    const dryRun = await transaction({ ...deletion, dryRun: true });
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    // A write to the IRI of its spelling is a write to another subject.
    expect((await post(triple(`${EX}s`, `${EX}q`, term('"b"')))).statusCode).toBe(201);
    expect((await transaction({ ...deletion, dryRun: true })).json().expectedStateHash).toBe(
      dryRun.json().expectedStateHash,
    );
    // Deleting another triple of the literal subject changes its graph.
    const otherDeletion = { deleteTripleIds: [other], insert: [] };
    const otherDryRun = await transaction({ ...otherDeletion, dryRun: true });
    expect(
      (
        await transaction({
          ...otherDeletion,
          dryRun: false,
          expectedStateHash: otherDryRun.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(200);
    const commit = await transaction({
      ...deletion,
      dryRun: false,
      expectedStateHash: dryRun.json().expectedStateHash,
    });
    expect(commit.statusCode).toBe(409);
  });

  it('hashes a literal subject that has no form the parse of its datatype takes, from the whole dataset', async () => {
    // A float that an earlier version stored as infinity reads back as "INF", which the parse of
    // xsd:float refuses (#182, #140), so the subject cannot be looked up by its value. A literal
    // subject stored before ADR 0009.
    const storedId = await storeTripleBelowTheApi(
      app,
      { type: 'float', value: 1.5 },
      { type: 'uri', value: `${EX}p` },
      { type: 'string', value: 'a' },
    );
    const other = await post(triple(`${EX}x`, `${EX}q`, term('"b"')));
    expect(other.statusCode, other.body).toBe(201);
    await db.query(asRole('onedb_owner', `UPDATE "dtFloat" SET "value" = 'Infinity'::real`));
    const deletion = { deleteTripleIds: [storedId], insert: [] };
    const read = vi.spyOn(CoreDatasetRepository.prototype, 'read');
    const dryRun = await transaction({ ...deletion, dryRun: true });
    // Full validation validates with the read for the hash (#143). Incremental validation falls
    // back to a full one for the node it cannot look up, and reads the dataset itself, as before;
    // how often depends on whether it knows the shapes yet.
    if (!incremental) expect(read).toHaveBeenCalledTimes(1);
    read.mockRestore();
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    // Another triple of that subject, written as SQL outside the API would, makes the dry run stale.
    await db.query(
      'INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") SELECT s."subjectId", o."predicateId", o."objectId" FROM "Triples" AS s, "Triples" AS o WHERE s."id" = $1 AND o."id" = $2',
      [storedId, other.json().tripleId],
    );
    expect(
      (
        await transaction({
          ...deletion,
          dryRun: false,
          expectedStateHash: dryRun.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(409);
  });

  it('hashes a literal subject without a form its parse takes after a commit from the whole dataset too, as the next dry run does (#130)', async () => {
    // Two triples of a literal subject stored before ADR 0009, whose float an earlier version
    // stored as infinity: it reads back as "INF", which the parse of xsd:float refuses.
    const subject = { type: 'float', value: 1.5 } as const;
    const first = await storeTripleBelowTheApi(
      app,
      subject,
      { type: 'uri', value: `${EX}p` },
      { type: 'string', value: 'a' },
    );
    const second = await storeTripleBelowTheApi(
      app,
      subject,
      { type: 'uri', value: `${EX}q` },
      { type: 'string', value: 'b' },
    );
    await db.query(asRole('onedb_owner', `UPDATE "dtFloat" SET "value" = 'Infinity'::real`));
    const deletion = { deleteTripleIds: [first], insert: [] };
    const dryRun = await transaction({ ...deletion, dryRun: true });
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    const commit = await transaction({
      ...deletion,
      dryRun: false,
      expectedStateHash: dryRun.json().expectedStateHash,
    });
    expect(commit.statusCode, commit.body).toBe(200);
    // The commit's hash of the graph as committed is the one the next dry run checks.
    const next = await transaction({ deleteTripleIds: [second], insert: [], dryRun: true });
    expect(next.statusCode, next.body).toBe(200);
    expect(commit.json().stateHash).toBe(next.json().expectedStateHash);
    expect(commit.json().stateHash).not.toBe(dryRun.json().expectedStateHash);
  });

  // Literal subjects that SQL outside the API can store and the reader does not find by their
  // value: a dateTime with more fraction digits than it reads back with, which reads as the term
  // of another value, and a literal in a table that does not fit its datatype (ADR 0002), also
  // beside the same term in its own table. Their triples count in the state hash all the same
  // (#258).
  const integerSeven = {
    type: 'typedLiteral',
    value: '7',
    datatype: 'http://www.w3.org/2001/XMLSchema#integer',
  } as const;
  it.each([
    [
      'a dtDateTime with six fraction digits',
      async (): Promise<TermBelowTheApi[]> => {
        const { rows } = await db.query<{ id: string }>(
          `WITH "value" AS (INSERT INTO "dtDateTime" ("value") VALUES ('2026-04-15 13:45:00.123456') RETURNING "id")
           INSERT INTO "valueList" ("dataTypeId", "valueId")
           SELECT (SELECT "id" FROM "dataTypes" WHERE "value" = 'dtDateTime'), "id" FROM "value"
           RETURNING "id"::text AS "id"`,
        );
        return [{ valueListId: rows[0]!.id }, { valueListId: rows[0]!.id }];
      },
    ],
    [
      '"7"^^xsd:integer in dtTypedLiteral',
      async (): Promise<TermBelowTheApi[]> => [integerSeven, integerSeven],
    ],
    [
      '"7"^^xsd:integer in dtInteger and in dtTypedLiteral',
      async (): Promise<TermBelowTheApi[]> => [{ type: 'integer', value: 7 }, integerSeven],
    ],
  ])(
    'hashes every triple of a literal subject stored as %s, so a stale dry run answers 409 (the steps of #258)',
    async (_, storedSubjects) => {
      const [subjectOfX, subjectOfY] = await storedSubjects();
      const [x, y] = [
        await storeTripleBelowTheApi(
          app,
          subjectOfX!,
          { type: 'uri', value: `${EX}p` },
          { type: 'string', value: 'x' },
        ),
        await storeTripleBelowTheApi(
          app,
          subjectOfY!,
          { type: 'uri', value: `${EX}q` },
          { type: 'string', value: 'y' },
        ),
      ];
      // Client A plans the deletion of X; client B deletes Y in the meantime.
      const deletionOfX = { deleteTripleIds: [x], insert: [] };
      const dryRunOfX = await transaction({ ...deletionOfX, dryRun: true });
      expect(dryRunOfX.statusCode, dryRunOfX.body).toBe(200);
      const deletionOfY = { deleteTripleIds: [y], insert: [] };
      const dryRunOfY = await transaction({ ...deletionOfY, dryRun: true });
      expect(dryRunOfY.json().expectedStateHash).toBe(dryRunOfX.json().expectedStateHash);
      const commitOfY = await transaction({
        ...deletionOfY,
        dryRun: false,
        expectedStateHash: dryRunOfY.json().expectedStateHash,
      });
      expect(commitOfY.statusCode, commitOfY.body).toBe(200);
      const commitOfX = await transaction({
        ...deletionOfX,
        dryRun: false,
        expectedStateHash: dryRunOfX.json().expectedStateHash,
      });
      expect(commitOfX.statusCode, commitOfX.body).toBe(409);
      expect(commitOfX.json().message).toBe('Touched subject graphs have changed');
      // The hash of the graph as B committed it is the one a new dry run of A checks (#130).
      const again = await transaction({ ...deletionOfX, dryRun: true });
      expect(again.json().expectedStateHash).toBe(commitOfY.json().stateHash);
      expect(
        (
          await transaction({
            ...deletionOfX,
            dryRun: false,
            expectedStateHash: again.json().expectedStateHash,
          })
        ).statusCode,
      ).toBe(200);
      expect(await datasets.read(db)).toEqual([]);
    },
  );

  it('reads a stored literal of every datatype back by its term, and not an IRI of its spelling', async () => {
    const objects = [
      '"true"^^xsd:boolean',
      '"7"^^xsd:short',
      '"70000"^^xsd:int',
      '"9007199254740993"^^xsd:long',
      '"123456789012345678901234567890"^^xsd:integer',
      '"1.50"^^xsd:decimal',
      '"-0.001"^^xsd:decimal',
      '"1.0E-3"^^xsd:double',
      '"1.7976931348623157E308"^^xsd:double',
      '"133.203125"^^xsd:float',
      '"3.4028235E38"^^xsd:float',
      '"-0"^^xsd:float',
      '"2024-02-29"^^xsd:date',
      '"13:45:00.10"^^xsd:time',
      '"2024-02-29T13:45:00.123456Z"^^xsd:dateTime',
      '"0AFF"^^xsd:hexBinary',
      `"${EX}o"`,
      `"${EX}o"^^xsd:anyURI`,
      '"tekst"@nl',
      '"tekst"@en',
    ];
    expect(
      (
        await batch([
          ...objects.map((object) => triple(`${EX}s`, `${EX}p`, term(object))),
          triple(`${EX}s`, `${EX}p`, iri(`${EX}o`)),
        ])
      ).statusCode,
    ).toBe(201);
    // A literal subject stored before ADR 0009.
    await storeTripleBelowTheApi(
      app,
      { type: 'string', value: `${EX}s` },
      { type: 'uri', value: `${EX}p` },
      { type: 'string', value: 'of the literal' },
    );
    const stored = await datasets.read(db);
    expect(stored).toHaveLength(objects.length + 2);
    const reader = datasets.reader(db);
    for (const { id, object } of stored.filter((t) => t.subject.type === 'iri')) {
      expect(
        (await reader.triplesWithObjects([`${EX}p`], [object])).map((t) => t.id),
        JSON.stringify(object),
      ).toEqual([id]);
    }
    const subject = (type: CoreTerm['type']): CoreTerm =>
      type === 'iri'
        ? { type, value: `${EX}s` }
        : { type, value: `${EX}s`, datatype: 'http://www.w3.org/2001/XMLSchema#string' };
    expect(
      (await reader.triplesOfSubjects([subject('literal')])).map((t) => t.object.value),
    ).toEqual(['of the literal']);
    expect(await reader.triplesOfSubjects([subject('iri')])).toHaveLength(objects.length + 1);
  });
  it('keeps the term it was asked for when the database finds an equal value of another form', async () => {
    // Through the API 1.50 is stored as 1.5. SQL outside the API can store 1.50, which the database
    // also finds for 1.5, as a subject and as an object; 1.5 is another term.
    expect((await post(triple(`${EX}s`, `${EX}amount`, term('"2"^^xsd:decimal')))).statusCode).toBe(
      201,
    );
    const {
      rows: [value],
    } = await db.query<{ id: string }>(
      `INSERT INTO "dtDecimal" ("value") VALUES ('1.50') RETURNING "id"::text AS "id"`,
    );
    const {
      rows: [listed],
    } = await db.query<{ id: string }>(
      'INSERT INTO "valueList" ("dataTypeId", "valueId") VALUES (4, $1) RETURNING "id"::text AS "id"',
      [value!.id],
    );
    await db.query(
      'INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") SELECT "subjectId", "predicateId", $1 FROM "Triples"',
      [listed!.id],
    );
    await db.query(
      'INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") SELECT $1, "predicateId", "objectId" FROM "Triples" ORDER BY "id" LIMIT 1',
      [listed!.id],
    );
    const reader = datasets.reader(db);
    const decimal = (lexical: string): CoreTerm => ({
      type: 'literal',
      value: lexical,
      datatype: 'http://www.w3.org/2001/XMLSchema#decimal',
    });
    expect(
      (await reader.triplesWithObjects([`${EX}amount`], [decimal('1.50')])).map(
        (t) => t.object.value,
      ),
    ).toEqual(['1.50']);
    expect(await reader.triplesWithObjects([`${EX}amount`], [decimal('1.5')])).toEqual([]);
    expect((await reader.triplesOfSubjects([decimal('1.50')])).map((t) => t.subject.value)).toEqual(
      ['1.50'],
    );
    expect(await reader.triplesOfSubjects([decimal('1.5')])).toEqual([]);
  });
});
