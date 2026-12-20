import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DatabaseService } from '../src/infrastructure/db/database.service';
import { bearer, TEST_CLIENT } from './auth/test-client.helper';
import { asRole, resetOneDbTestData } from './onedb-test-db';
import { startTestApp } from './test-app.helper';
import { iri, t } from './triple-terms.helper';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const SH = 'http://www.w3.org/ns/shacl#';
const ex = 'https://report.e2e/';

// The report of every route through HTTP, with SHACL_MAX_REPORT_RESULTS at 2 (#129).
describe.each([
  ['full', 'false'],
  ['incremental', 'true'],
])('The validation report over HTTP (%s validation)', (_mode, incremental) => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  const post = (url: string, payload?: object) =>
    app.inject({
      method: 'POST',
      url,
      headers: { authorization: bearer(TEST_CLIENT) },
      ...(payload ? { payload } : {}),
    });

  beforeAll(async () => {
    process.env.SHACL_INCREMENTAL_VALIDATION = incremental;
    process.env.SHACL_MAX_REPORT_RESULTS = '2';
    ({ app, db } = await startTestApp({ authenticate: false }));
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
    // Every Record needs an ex:name.
    const shape = [
      t(ex + 'S', RDF + 'type', SH + 'NodeShape'),
      t(ex + 'S', SH + 'targetClass', ex + 'Record'),
      t(ex + 'S', SH + 'property', ex + 'S-name'),
      t(ex + 'S-name', SH + 'path', ex + 'name'),
      { subject: iri(ex + 'S-name'), predicate: iri(SH + 'minCount'), object: { term: '1' } },
    ];
    expect(
      (await post('/triples/batch', { mode: 'all-or-nothing', items: shape })).statusCode,
    ).toBe(201);
  });
  afterAll(async () => {
    await app?.close();
    delete process.env.SHACL_INCREMENTAL_VALIDATION;
    delete process.env.SHACL_MAX_REPORT_RESULTS;
  });

  const records = (n: number) =>
    Array.from({ length: n }, (_, i) => t(`${ex}r${i}`, RDF + 'type', ex + 'Record'));

  it('cuts the 400 of a write and marks it truncated, in the order of the focus nodes', async () => {
    const response = await post('/triples/batch', { mode: 'all-or-nothing', items: records(3) });
    expect(response.statusCode).toBe(400);
    const body = response.json();
    expect(body).toMatchObject({
      message: 'SHACL validation failed',
      truncated: true,
      appliedShapeIds: [ex + 'S'],
    });
    expect(body.errors.map((error: { focusNode: string }) => error.focusNode)).toEqual([
      `${ex}r0`,
      `${ex}r1`,
    ]);
  });

  it('cuts the report of a dry run and marks it truncated', async () => {
    const response = await post('/triples/transaction', {
      deleteTripleIds: [],
      insert: records(3),
      dryRun: true,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().validation).toMatchObject({
      valid: false,
      conforms: false,
      truncated: true,
    });
    expect(response.json().validation.errors).toHaveLength(2);
  });

  it('gives a violating item of a best-effort batch its report, as a whole write gets it', async () => {
    const response = await post('/triples/batch', { mode: 'best-effort', items: records(1) });
    expect(response.statusCode).toBe(201);
    expect(response.json().items[0]).toMatchObject({
      success: false,
      error: {
        statusCode: 400,
        message: 'SHACL validation failed',
        appliedShapeIds: [ex + 'S'],
        errors: [expect.objectContaining({ code: 'MinCountViolation', focusNode: `${ex}r0` })],
      },
    });
  });

  it('percent-encodes a path IRI that an HD from before the IRI grammar stored (#237)', async () => {
    // Two warnings for ex:x, on the path ex:old and on the sequence ex:old/^ex:q.
    const shape = [
      t(ex + 'Q', RDF + 'type', SH + 'NodeShape'),
      t(ex + 'Q', SH + 'targetNode', ex + 'x'),
      t(ex + 'Q', SH + 'property', ex + 'Q-plain'),
      t(ex + 'Q', SH + 'property', ex + 'Q-sequence'),
      t(ex + 'Q-plain', SH + 'path', ex + 'old'),
      t(ex + 'Q-sequence', SH + 'path', ex + 'Q-list'),
      t(ex + 'Q-list', RDF + 'first', ex + 'old'),
      t(ex + 'Q-list', RDF + 'rest', ex + 'Q-rest'),
      t(ex + 'Q-rest', RDF + 'first', ex + 'Q-inverse'),
      t(ex + 'Q-rest', RDF + 'rest', RDF + 'nil'),
      t(ex + 'Q-inverse', SH + 'inversePath', ex + 'q'),
      ...['Q-plain', 'Q-sequence'].flatMap((property) => [
        t(ex + property, SH + 'severity', SH + 'Warning'),
        { subject: iri(ex + property), predicate: iri(SH + 'maxCount'), object: { term: '0' } },
      ]),
      t(ex + 'x', ex + 'old', ex + 'y'),
      t(ex + 'z', ex + 'q', ex + 'y'),
    ];
    expect(
      (await post('/triples/batch', { mode: 'all-or-nothing', items: shape })).statusCode,
    ).toBe(201);
    // The IRI as an HD from before ADR 0009 could store it, with characters that the IRI grammar
    // refuses, as the owner of the database can still write it.
    await db.query(
      asRole(
        'onedb_owner',
        `UPDATE "dtIri" SET "value" = '${ex}old>|^<https://evil.e2e/ x' WHERE "value" = '${ex}old'`,
      ),
    );
    const response = await post('/validation/dataset');
    expect(response.statusCode, response.body).toBe(200);
    const encoded = `${ex}old%3E%7C%5E%3Chttps://evil.e2e/%20x`;
    expect(
      response
        .json()
        .warnings.map((warning: { shapeId: string; path: string }) => [
          warning.shapeId,
          warning.path,
        ]),
    ).toEqual([
      [ex + 'Q-plain', encoded],
      [ex + 'Q-sequence', `<${encoded}>/^<${ex}q>`],
    ]);
  });

  it('gives the audit the report contract', async () => {
    const response = await post('/validation/dataset');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      valid: true,
      conforms: true,
      errors: [],
      warnings: [],
      appliedShapeIds: [],
    });
  });
});
