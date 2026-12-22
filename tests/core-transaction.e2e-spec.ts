import { createHash } from 'node:crypto';
import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { beforeAll, afterAll, beforeEach, describe, it, expect, vi } from 'vitest';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { CoreDatasetRepository } from '../src/validation/shacl/core-dataset';
import { resetOneDbTestData } from './onedb-test-db';
import { startTestApp } from './test-app.helper';
import { t } from './triple-terms.helper';

const base = 'https://transaction.test/',
  SH = 'http://www.w3.org/ns/shacl#',
  RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  XSD = 'http://www.w3.org/2001/XMLSchema#';
describe('Core validation and atomic triple transactions', () => {
  let app: NestFastifyApplication, db: DatabaseService;
  beforeAll(async () => {
    ({ app, db } = await startTestApp());
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
  });
  const batch = async (items: unknown[], mode = 'all-or-nothing') =>
    app.inject({ method: 'POST', url: '/triples/batch', payload: { mode, items } });
  const mutate = async (body: object) =>
    app.inject({ method: 'POST', url: '/triples/transaction', payload: body });
  async function maxOne() {
    expect(
      (
        await batch([
          t(base + 'S', RDF + 'type', SH + 'NodeShape'),
          t(base + 'S', SH + 'targetNode', base + 'a'),
          t(base + 'S', SH + 'property', base + 'P'),
          t(base + 'P', SH + 'path', base + 'value'),
          { ...t(base + 'P', SH + 'maxCount', '1', true), object: { term: '1' } },
        ])
      ).statusCode,
    ).toBe(201);
  }
  it('requires client credentials; the removed x-triple-mutation-token alone answers 401', async () => {
    const anonymous = (headers: Record<string, string> = {}) =>
      app.inject({
        method: 'POST',
        url: '/triples/transaction',
        headers: { authorization: '', ...headers },
        payload: { deleteTripleIds: [], insert: [], dryRun: true },
      });
    expect((await anonymous()).statusCode).toBe(401);
    const token = await anonymous({ 'x-triple-mutation-token': 'test-mutation-token' });
    expect(token.statusCode).toBe(401);
    expect(token.headers['www-authenticate']).toBe('Bearer');
    expect(token.json()).toMatchObject({ statusCode: 401, message: 'Authentication required' });
    expect((await mutate({ deleteTripleIds: [], insert: [], dryRun: true })).statusCode).toBe(200);
  });
  it('previews without writing, replaces exact triples and rejects stale hashes', async () => {
    await maxOne();
    const old = (await batch([t(base + 'a', base + 'value', 'old', true)])).json().items[0].triple
      .tripleId;
    const request = {
      deleteTripleIds: [old],
      insert: [t(base + 'a', base + 'value', 'new', true)],
    };
    const preview = await mutate({ ...request, dryRun: true });
    expect(preview.statusCode).toBe(200);
    const report = {
      valid: true,
      conforms: true,
      appliedShapeIds: [base + 'S'],
      errors: [],
      warnings: [],
    };
    // Only what TripleTransactionResponseDto declares (#130).
    expect(preview.json()).toEqual({
      dryRun: true,
      expectedStateHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      deletedCount: 1,
      insertedCount: 1,
      validation: report,
    });
    expect((await app.inject({ method: 'GET', url: '/triples/' + old })).statusCode).toBe(200);
    expect(
      (await mutate({ ...request, dryRun: false, expectedStateHash: '0'.repeat(64) })).statusCode,
    ).toBe(409);
    const result = await mutate({
      ...request,
      dryRun: false,
      expectedStateHash: preview.json().expectedStateHash,
    });
    expect(result.statusCode).toBe(200);
    // A commit also returns the ids of its inserts and the hash of the graphs as committed.
    const committed = result.json();
    expect(committed).toEqual({
      dryRun: false,
      expectedStateHash: preview.json().expectedStateHash,
      deletedCount: 1,
      insertedCount: 1,
      validation: report,
      insertedTripleIds: [expect.stringMatching(/^[1-9][0-9]*$/)],
      stateHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(committed.stateHash).not.toBe(committed.expectedStateHash);
    const inserted = await app.inject({
      method: 'GET',
      url: '/triples/' + committed.insertedTripleIds[0],
    });
    expect(inserted.json().object.rawValue).toBe('new');
    // The hash after the commit is the one that a dry run of the next change to the subject checks.
    const next = await mutate({
      deleteTripleIds: committed.insertedTripleIds,
      insert: [t(base + 'a', base + 'value', 'newer', true)],
      dryRun: true,
    });
    expect(next.json().expectedStateHash).toBe(committed.stateHash);
    expect((await app.inject({ method: 'GET', url: '/triples/' + old })).statusCode).toBe(404);
    expect(
      (
        await mutate({
          ...request,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(409);
  });
  it('writes a triple that a commit sends twice once', async () => {
    const twice = [
      t(base + 'b', base + 'value', 'x', true),
      t(base + 'b', base + 'value', 'x', true),
    ];
    const preview = await mutate({ deleteTripleIds: [], insert: twice, dryRun: true });
    expect(preview.statusCode).toBe(200);
    const commit = await mutate({
      deleteTripleIds: [],
      insert: twice,
      dryRun: false,
      expectedStateHash: preview.json().expectedStateHash,
    });
    expect(commit.statusCode).toBe(200);
    const stored = await db.query<{ id: string }>('SELECT "id"::text AS "id" FROM "Triples"');
    expect(stored.rows).toHaveLength(1);
    // Both inserts name the one stored triple.
    expect(commit.json()).toEqual({
      dryRun: false,
      expectedStateHash: preview.json().expectedStateHash,
      deletedCount: 0,
      insertedCount: 2,
      validation: { valid: true, conforms: true, appliedShapeIds: [], errors: [], warnings: [] },
      insertedTripleIds: [stored.rows[0]!.id, stored.rows[0]!.id],
      stateHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });
  it('returns the ids of the inserts in the order of insert, a stored triple among them (#130)', async () => {
    const existing = t(base + 'c', base + 'value', 'existing', true);
    expect((await batch([existing])).statusCode).toBe(201);
    // The stored triple has the lowest id and sits between two new ones, so a reversed or a
    // sorted list names another triple at some position.
    const insert = [
      t(base + 'c', base + 'value', 'first', true),
      existing,
      t(base + 'c', base + 'value', 'last', true),
    ];
    const preview = await mutate({ deleteTripleIds: [], insert, dryRun: true });
    const commit = await mutate({
      deleteTripleIds: [],
      insert,
      dryRun: false,
      expectedStateHash: preview.json().expectedStateHash,
    });
    expect(commit.statusCode, commit.body).toBe(200);
    const objects: unknown[] = [];
    for (const id of commit.json().insertedTripleIds as string[])
      objects.push(
        (await app.inject({ method: 'GET', url: '/triples/' + id })).json().object.rawValue,
      );
    expect(objects).toEqual(['first', 'existing', 'last']);
  });
  it('rejects invalid candidates and rolls back all-or-nothing writes', async () => {
    await maxOne();
    const request = {
      deleteTripleIds: [],
      insert: [
        t(base + 'a', base + 'value', 'first', true),
        t(base + 'a', base + 'value', 'second', true),
      ],
    };
    // 'first' alone would conform, so a valid store does not show that nothing of a refused write stayed.
    const count = async () =>
      (await db.query<{ count: string }>('SELECT count(*) AS "count" FROM "Triples"')).rows[0]!
        .count;
    const before = await count();
    const preview = await mutate({ ...request, dryRun: true });
    expect(preview.json().validation.valid).toBe(false);
    expect(
      (
        await mutate({
          ...request,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(400);
    expect(await count()).toBe(before);
    const refused = await batch(request.insert);
    expect(refused.statusCode).toBe(400);
    // A violation is a verdict on the whole batch, not on one of its items: no index (#130).
    expect(refused.json()).toEqual({
      statusCode: 400,
      message: 'SHACL validation failed',
      method: 'POST',
      path: '/triples/batch',
      timestamp: expect.any(String),
      errors: [expect.objectContaining({ code: 'MaxCountViolation', focusNode: base + 'a' })],
      appliedShapeIds: [base + 'S'],
    });
    expect(await count()).toBe(before);
    const audit = await app.inject({ method: 'POST', url: '/validation/dataset' });
    expect(audit.json().valid).toBe(true);
  });
  it('serializes concurrent writes and validates each best-effort item', async () => {
    await maxOne();
    const responses = await Promise.all([
      batch([t(base + 'a', base + 'value', 'first', true)]),
      batch([t(base + 'a', base + 'value', 'second', true)]),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 400]);
    const result = await batch(
      [t(base + 'a', base + 'value', 'third', true), t(base + 'b', base + 'value', 'free', true)],
      'best-effort',
    );
    expect(result.json()).toMatchObject({ succeeded: 1, failed: 1 });
  });
  it('detects indirect effects and malformed schema edits before commit', async () => {
    const items = [
      t(base + 'S', RDF + 'type', SH + 'NodeShape'),
      t(base + 'S', SH + 'targetObjectsOf', base + 'link'),
      t(base + 'S', SH + 'class', base + 'Person'),
    ];
    expect((await batch(items)).statusCode).toBe(201);
    expect((await batch([t(base + 'source', base + 'link', base + 'missing')])).statusCode).toBe(
      400,
    );
    expect(
      (
        await batch([
          t(base + 'source', base + 'link', base + 'person'),
          t(base + 'person', RDF + 'type', base + 'Person'),
        ])
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await batch([
          t(base + 'Bad', RDF + 'type', SH + 'NodeShape'),
          t(base + 'Bad', SH + 'or', base + 'not-list'),
        ])
      ).statusCode,
    ).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json().valid).toBe(
      true,
    );
  });
});

// The transaction itself reads only the deleted triples and the graphs of the touched IRI subjects
// by their IRIs (#143): full validation reads the whole dataset once to validate, and incremental
// validation does not read it. A literal subject, which only an older HD or SQL outside the API
// stored, is hashed from the whole dataset (#258, tests/literal-nodes.e2e-spec.ts).
describe.each([false, true])(
  'The state hash of IRI subjects, with incremental validation %s',
  (incremental) => {
    let app: NestFastifyApplication, db: DatabaseService;
    beforeAll(async () => {
      process.env.SHACL_INCREMENTAL_VALIDATION = String(incremental);
      ({ app, db } = await startTestApp());
    });
    beforeEach(async () => {
      await resetOneDbTestData(db);
    });
    afterAll(async () => {
      await app?.close();
      delete process.env.SHACL_INCREMENTAL_VALIDATION;
    });
    const mutate = async (body: object) =>
      app.inject({ method: 'POST', url: '/triples/transaction', payload: body });

    it('reads the whole dataset only to validate in full, and hashes the graphs of the subjects as before', async () => {
      const reads = incremental ? 0 : 1;
      // A shape that applies to the subject, so that incremental validation validates it.
      const written = await app.inject({
        method: 'POST',
        url: '/triples/batch',
        payload: {
          mode: 'all-or-nothing',
          items: [
            t(base + 'S', RDF + 'type', SH + 'NodeShape'),
            t(base + 'S', SH + 'targetNode', base + 'a'),
            t(base + 'S', SH + 'property', base + 'P'),
            t(base + 'P', SH + 'path', base + 'value'),
            { ...t(base + 'P', SH + 'maxCount', '1', true), object: { term: '1' } },
            t(base + 'a', base + 'value', 'old', true),
            t(base + 'b', base + 'value', 'untouched', true),
          ],
        },
      });
      expect(written.statusCode, written.body).toBe(201);
      const old = written.json().items[5].triple.tripleId as string;
      const request = {
        deleteTripleIds: [old],
        insert: [t(base + 'a', base + 'value', 'new', true)],
      };
      const read = vi.spyOn(CoreDatasetRepository.prototype, 'read');
      let preview, commit;
      try {
        preview = await mutate({ ...request, dryRun: true });
        expect(preview.statusCode, preview.body).toBe(200);
        expect(read).toHaveBeenCalledTimes(reads);
        read.mockClear();
        commit = await mutate({
          ...request,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        });
        expect(commit.statusCode, commit.body).toBe(200);
        expect(read).toHaveBeenCalledTimes(reads);
      } finally {
        read.mockRestore();
      }
      // The SHA-256 of the touched subjects, by value and sorted, and of their stored triples in the
      // order of their IDs, with the terms as the validator reads them.
      const hash = (triples: Array<{ id: string; value: string }>) =>
        createHash('sha256')
          .update(
            JSON.stringify({
              subjects: [base + 'a'],
              triples: triples.map(({ id, value }) => ({
                id,
                subject: { type: 'iri', value: base + 'a' },
                predicate: { type: 'iri', value: base + 'value' },
                object: { type: 'literal', value, datatype: XSD + 'string' },
              })),
            }),
          )
          .digest('hex');
      expect(preview.json().expectedStateHash).toBe(hash([{ id: old, value: 'old' }]));
      expect(commit.json().stateHash).toBe(
        hash([{ id: commit.json().insertedTripleIds[0], value: 'new' }]),
      );
    });
  },
);
