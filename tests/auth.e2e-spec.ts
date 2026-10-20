import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService, type QueryExecutor } from '../src/infrastructure/db/database.service';
import { CoreValidationService } from '../src/validation/shacl/core-validation.service';
import { generateSecret } from '../src/auth/client-credentials';
import { bearer, configureTestAuthEnv, TEST_CLIENT, type TestClient } from './auth/test-client.helper';
import { configureOneDbTestEnv, ensureOneDbTestDatabase, ensureOneDbTestSchema, resetOneDbTestData } from './onedb-test-db';

const iri = (value: string) => ({ term: '<' + value + '>' });
const t = (s: string, p: string, o: string, literal = false) => ({ subject: iri(s), predicate: iri(p), object: literal ? { term: JSON.stringify(o) } : iri(o) });
const base = 'https://auth.e2e/', SH = 'http://www.w3.org/ns/shacl#', RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

// One client per caller with the least scopes, as the consumers configure them.
const reader: TestClient = { id: 'e2e-reader', secret: generateSecret(), scopes: ['triples:read', 'validation:read'] };
const writer: TestClient = { id: 'e2e-writer', secret: generateSecret(), scopes: ['triples:read', 'triples:write', 'triples:transaction'] };
const admin: TestClient = { ...TEST_CLIENT };

describe('Client authentication and scopes against PostgreSQL', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let core: CoreValidationService;
  const as = (client: TestClient | undefined, method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { ...(client ? { authorization: bearer(client) } : {}), ...headers }, ...(payload ? { payload } : {}) });
  const count = async () => Number((await db.query<{ count: string }>('SELECT count(*)::text AS count FROM "Triples"')).rows[0]!.count);

  beforeAll(async () => {
    configureOneDbTestEnv();
    configureTestAuthEnv([reader, writer, admin]);
    await ensureOneDbTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = module.get(DatabaseService);
    core = module.get(CoreValidationService);
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => { await resetOneDbTestData(db); });
  afterEach(() => { vi.restoreAllMocks(); });
  afterAll(async () => {
    await app?.close();
    configureTestAuthEnv();
  });

  it('keeps /health public and reports authentication and TLS', async () => {
    const response = await as(undefined, 'GET', '/health');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ authentication: { mode: 'enforced' }, tls: { mode: 'off', clientCertificates: 'off', notAfter: null } });
  });

  it('answers 401 without credentials and 200 to a client with triples:read', async () => {
    const refused = await as(undefined, 'GET', '/triples');
    expect(refused.statusCode).toBe(401);
    expect(refused.headers['www-authenticate']).toBe('Bearer');
    expect((await as(reader, 'GET', '/triples')).statusCode).toBe(200);
    expect((await as(reader, 'GET', '/validation/capabilities')).statusCode).toBe(200);
  });

  it('answers 403 to a read-only client on a write and writes nothing', async () => {
    const response = await as(reader, 'POST', '/triples', t(base + 'a', base + 'name', 'A', true));
    expect(response.statusCode).toBe(403);
    expect(response.json().message).toBe('triples:write scope required');
    expect((await as(reader, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: [t(base + 'a', base + 'name', 'A', true)] })).statusCode).toBe(403);
    expect((await as(reader, 'POST', '/triples/transaction', { deleteTripleIds: [], insert: [], dryRun: true })).json().message).toBe('triples:transaction scope required');
    expect(await count()).toBe(0);
  });

  it('keeps the validation audit to clients with validation:audit', async () => {
    expect((await as(writer, 'POST', '/validation/dataset')).json()).toMatchObject({ statusCode: 403, message: 'validation:audit scope required' });
    expect((await as(admin, 'POST', '/validation/dataset')).statusCode).toBe(200);
  });

  it('refuses a shape insert without shapes:write on every write route and writes nothing', async () => {
    const shape = [t(base + 'S', RDF + 'type', SH + 'NodeShape'), t(base + 'S', SH + 'targetClass', base + 'Person')];
    const expectForbidden = async (response: Awaited<ReturnType<typeof as>>) => {
      expect(response.statusCode).toBe(403);
      expect(response.json().message).toBe('shapes:write scope required');
    };

    await expectForbidden(await as(writer, 'POST', '/triples', shape[1]!));
    await expectForbidden(await as(writer, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: shape }));
    await expectForbidden(await as(writer, 'POST', '/triples/batch', { mode: 'best-effort', items: [t(base + 'a', base + 'name', 'A', true), ...shape] }));
    await expectForbidden(await as(writer, 'POST', '/triples/transaction', { deleteTripleIds: [], insert: shape, dryRun: true }));
    expect(await count()).toBe(0);

    expect((await as(admin, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: shape })).statusCode).toBe(201);
    expect(await count()).toBe(2);
  });

  it('refuses the deletion of a shape triple without shapes:write and keeps it', async () => {
    const created = await as(admin, 'POST', '/triples', t(base + 'S', SH + 'targetClass', base + 'Person'));
    const id = created.json().tripleId as string;
    const transaction = (client: TestClient, body: object) => as(client, 'POST', '/triples/transaction', { deleteTripleIds: [id], insert: [], ...body });

    const refused = await transaction(writer, { dryRun: true });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toBe('shapes:write scope required');
    expect((await as(admin, 'GET', `/triples/${id}`)).statusCode).toBe(200);

    const preview = await transaction(admin, { dryRun: true });
    expect(preview.statusCode).toBe(200);
    expect((await transaction(admin, { dryRun: false, expectedStateHash: preview.json().expectedStateHash })).statusCode).toBe(200);
    expect((await as(admin, 'GET', `/triples/${id}`)).statusCode).toBe(404);
  });

  it('refuses changes without SHACL terms to stored shapes, such as a list of sh:in, and leaves data lists alone', async () => {
    const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
    const shape = [
      t(base + 'S', RDF + 'type', SH + 'NodeShape'), t(base + 'S', SH + 'targetClass', base + 'Person'), t(base + 'S', SH + 'property', base + 'P'),
      t(base + 'P', SH + 'path', base + 'status'), t(base + 'P', SH + 'in', base + 'l1'),
      t(base + 'l1', RDF + 'first', 'active', true), t(base + 'l1', RDF + 'rest', base + 'l2'),
      t(base + 'l2', RDF + 'first', 'closed', true), t(base + 'l2', RDF + 'rest', RDF + 'nil'),
    ];
    expect((await as(admin, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: shape })).statusCode).toBe(201);
    const stored = await count();
    const tail = (await as(admin, 'GET', `/triples?subjectType=uri&subjectValue=${encodeURIComponent(base + 'l2')}`)).json().items
      .find((item: { predicate: { rawValue: string } }) => item.predicate.rawValue === RDF + 'rest').tripleId as string;

    // A third allowed value, appended to the list: no SHACL term in any of the triples.
    const append = { deleteTripleIds: [tail], insert: [t(base + 'l2', RDF + 'rest', base + 'l3'), t(base + 'l3', RDF + 'first', 'archived', true), t(base + 'l3', RDF + 'rest', RDF + 'nil')] };
    for (const response of [
      await as(writer, 'POST', '/triples/transaction', { ...append, dryRun: true }),
      await as(writer, 'POST', '/triples', t(base + 'l1', RDFS + 'comment', 'x', true)),
      await as(writer, 'POST', '/triples', t(base + 'P', RDFS + 'label', 'Status', true)),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(response.json().message).toBe('shapes:write scope required');
    }
    expect(await count()).toBe(stored);
    expect((await as(admin, 'POST', '/triples/transaction', { ...append, dryRun: true })).statusCode).toBe(200);

    // Data: an RDF list of its own, the property and the class that the shape names.
    const data = [
      t(base + 'a', base + 'items', base + 'd1'), t(base + 'd1', RDF + 'first', 'x', true), t(base + 'd1', RDF + 'rest', RDF + 'nil'),
      t(base + 'status', RDFS + 'label', 'Status', true), t(base + 'Person', RDFS + 'label', 'Person', true),
    ];
    expect((await as(writer, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: data })).statusCode).toBe(201);
    expect(await count()).toBe(stored + data.length);
  });

  it('writes the audit line with the client and x-on-behalf-of, and names both inside the transaction', async () => {
    const lines = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const seen: Record<string, string | null>[] = [];
    // Runs inside the write's transaction, after the triples are written and before the commit.
    const assertWritten = core.assertWritten.bind(core);
    vi.spyOn(core, 'assertWritten').mockImplementation(async (executor: QueryExecutor, change) => {
      const { rows } = await executor.query<Record<string, string | null>>(
        "SELECT current_setting('hd.client', true) AS client, current_setting('hd.on_behalf_of', true) AS \"onBehalfOf\", current_setting('application_name') AS application, (SELECT application_name FROM pg_stat_activity WHERE pid = pg_backend_pid()) AS activity",
      );
      seen.push(rows[0]!);
      return assertWritten(executor, change);
    });

    const response = await as(writer, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: [t(base + 'a', base + 'name', 'A', true), t(base + 'b', base + 'name', 'B', true)] }, { 'x-on-behalf-of': 'urn:user:jane' });
    expect(response.statusCode).toBe(201);

    expect(seen).toEqual([{ client: 'e2e-writer', onBehalfOf: 'urn:user:jane', application: 'hd:e2e-writer', activity: 'hd:e2e-writer' }]);
    const audit = lines.mock.calls
      .filter((_, index) => (lines.mock.contexts[index] as { context?: string }).context === 'Audit')
      .map(([line]) => JSON.parse(String(line)));
    expect(audit).toEqual([{
      event: 'request', client: 'e2e-writer', credential: 'bearer', onBehalfOf: 'urn:user:jane', method: 'POST', route: '/triples/batch',
      status: 201, durationMs: expect.any(Number), batchSize: 2, inserted: 2, failed: 0,
    }]);

    // The settings are local to the transaction: the pooled connection carries nothing over.
    const after = await db.query<{ client: string | null }>("SELECT current_setting('hd.client', true) AS client");
    expect(after.rows[0]!.client ?? '').toBe('');
  });

  it('lets a client with triples:write write data', async () => {
    expect((await as(writer, 'POST', '/triples', t(base + 'a', base + 'name', 'A', true))).statusCode).toBe(201);
    expect(await count()).toBe(1);
  });
});
