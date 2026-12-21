import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Parser } from 'n3';
import { type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { auditLog } from '../src/auth/audit-line';
import { DatabaseService, type QueryExecutor } from '../src/infrastructure/db/database.service';
import { ALL_SCOPES } from '../src/config/auth.config';
import { runWithRequestClient } from '../src/common/request-context';
import { parseEnv } from '../src/config/env.schema';
import { CoreValidationService } from '../src/validation/shacl/core-validation.service';
import { TripleService } from '../src/infrastructure/onedb-triples/triple.service';
import { CoreDatasetRepository } from '../src/validation/shacl/core-dataset';
import { generateSecret } from '../src/auth/client-credentials';
import {
  bearer,
  configureTestAuthEnv,
  TEST_CLIENT,
  type TestClient,
} from './auth/test-client.helper';
import { auditLines } from './auth/audit-lines.helper';
import { resetOneDbTestData } from './onedb-test-db';
import { storeTripleBelowTheApi } from './stored-triples.helper';
import { startTestApp } from './test-app.helper';
import { iri, t } from './triple-terms.helper';

const base = 'https://auth.e2e/',
  SH = 'http://www.w3.org/ns/shacl#',
  RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

// One client per caller with the least scopes, as the consumers configure them.
const reader: TestClient = {
  id: 'e2e-reader',
  secret: generateSecret(),
  scopes: ['triples:read', 'validation:read'],
};
const writer: TestClient = {
  id: 'e2e-writer',
  secret: generateSecret(),
  scopes: ['triples:read', 'triples:write', 'triples:transaction'],
};
const admin: TestClient = { ...TEST_CLIENT };
// A client that may see the validation's capabilities and shapes, and no data.
const validationReader: TestClient = {
  id: 'e2e-validation-reader',
  secret: generateSecret(),
  scopes: ['validation:read'],
};

describe('Client authentication and scopes against PostgreSQL', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let core: CoreValidationService;
  let triples: TripleService;
  let datasets: CoreDatasetRepository;
  const as = (
    client: TestClient | undefined,
    method: 'GET' | 'POST',
    url: string,
    payload?: object,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method,
      url,
      headers: { ...(client ? { authorization: bearer(client) } : {}), ...headers },
      ...(payload ? { payload } : {}),
    });
  const count = async () =>
    Number(
      (await db.query<{ count: string }>('SELECT count(*)::text AS count FROM "Triples"')).rows[0]!
        .count,
    );

  beforeAll(async () => {
    const started = await startTestApp({
      clients: [reader, writer, admin, validationReader],
      authenticate: false,
    });
    ({ app, db } = started);
    core = started.module.get(CoreValidationService);
    triples = started.module.get(TripleService);
    datasets = started.module.get(CoreDatasetRepository);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await app?.close();
    configureTestAuthEnv();
  });

  it('keeps /health public and reports authentication, TLS and the database connection', async () => {
    const response = await as(undefined, 'GET', '/health');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      authentication: { mode: 'enforced' },
      tls: { mode: 'off', clientCertificates: 'off', notAfter: null },
    });
    // DB_SSL_MODE=disable, unless the environment sets another mode.
    const ssl = (
      response.json() as {
        database: {
          ssl: {
            mode: string;
            serverCertificateNotAfter: string | null;
            clientCertificateNotAfter: string | null;
          };
        };
      }
    ).database.ssl;
    expect(ssl.mode).toBe(parseEnv(process.env).DB_SSL_MODE);
    if (ssl.mode === 'disable') {
      expect(ssl).toEqual({
        mode: 'disable',
        serverCertificateNotAfter: null,
        clientCertificateNotAfter: null,
      });
    } else {
      expect(Date.parse(ssl.serverCertificateNotAfter ?? '')).toBeGreaterThan(Date.now());
    }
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
    expect(
      (
        await as(reader, 'POST', '/triples/batch', {
          mode: 'all-or-nothing',
          items: [t(base + 'a', base + 'name', 'A', true)],
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await as(reader, 'POST', '/triples/transaction', {
          deleteTripleIds: [],
          insert: [],
          dryRun: true,
        })
      ).json().message,
    ).toBe('triples:transaction scope required');
    expect(await count()).toBe(0);
  });

  it('keeps the validation audit to clients with validation:audit', async () => {
    expect((await as(writer, 'POST', '/validation/dataset')).json()).toMatchObject({
      statusCode: 403,
      message: 'validation:audit scope required',
    });
    expect((await as(admin, 'POST', '/validation/dataset')).statusCode).toBe(200);
  });

  it('refuses a shape insert without shapes:write on every write route and writes nothing', async () => {
    const shape = [
      t(base + 'S', RDF + 'type', SH + 'NodeShape'),
      t(base + 'S', SH + 'targetClass', base + 'Person'),
    ];
    const expectForbidden = async (response: Awaited<ReturnType<typeof as>>) => {
      expect(response.statusCode).toBe(403);
      expect(response.json().message).toBe('shapes:write scope required');
    };

    await expectForbidden(await as(writer, 'POST', '/triples', shape[1]!));
    await expectForbidden(
      await as(writer, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: shape }),
    );
    await expectForbidden(
      await as(writer, 'POST', '/triples/batch', {
        mode: 'best-effort',
        items: [t(base + 'a', base + 'name', 'A', true), ...shape],
      }),
    );
    await expectForbidden(
      await as(writer, 'POST', '/triples/transaction', {
        deleteTripleIds: [],
        insert: shape,
        dryRun: true,
      }),
    );
    expect(await count()).toBe(0);

    expect(
      (await as(admin, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: shape }))
        .statusCode,
    ).toBe(201);
    expect(await count()).toBe(2);
  });

  it('refuses the deletion of a shape triple without shapes:write and keeps it', async () => {
    const created = await as(
      admin,
      'POST',
      '/triples',
      t(base + 'S', SH + 'targetClass', base + 'Person'),
    );
    const id = created.json().tripleId as string;
    const transaction = (client: TestClient, body: object) =>
      as(client, 'POST', '/triples/transaction', { deleteTripleIds: [id], insert: [], ...body });

    const refused = await transaction(writer, { dryRun: true });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toBe('shapes:write scope required');
    expect((await as(admin, 'GET', `/triples/${id}`)).statusCode).toBe(200);

    const preview = await transaction(admin, { dryRun: true });
    expect(preview.statusCode).toBe(200);
    expect(
      (
        await transaction(admin, {
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(200);
    expect((await as(admin, 'GET', `/triples/${id}`)).statusCode).toBe(404);
  });

  it('refuses changes without SHACL terms to stored shapes, such as a list of sh:in, and leaves data lists alone', async () => {
    const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
    const shape = [
      t(base + 'S', RDF + 'type', SH + 'NodeShape'),
      t(base + 'S', SH + 'targetClass', base + 'Person'),
      t(base + 'S', SH + 'property', base + 'P'),
      t(base + 'P', SH + 'path', base + 'status'),
      t(base + 'P', SH + 'in', base + 'l1'),
      t(base + 'l1', RDF + 'first', 'active', true),
      t(base + 'l1', RDF + 'rest', base + 'l2'),
      t(base + 'l2', RDF + 'first', 'closed', true),
      t(base + 'l2', RDF + 'rest', RDF + 'nil'),
    ];
    expect(
      (await as(admin, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: shape }))
        .statusCode,
    ).toBe(201);
    const stored = await count();
    const tail = (
      await as(
        admin,
        'GET',
        `/triples?subjectType=uri&subjectValue=${encodeURIComponent(base + 'l2')}`,
      )
    )
      .json()
      .items.find(
        (item: { predicate: { rawValue: string } }) => item.predicate.rawValue === RDF + 'rest',
      ).tripleId as string;

    // A third allowed value, appended to the list: no SHACL term in any of the triples.
    const append = {
      deleteTripleIds: [tail],
      insert: [
        t(base + 'l2', RDF + 'rest', base + 'l3'),
        t(base + 'l3', RDF + 'first', 'archived', true),
        t(base + 'l3', RDF + 'rest', RDF + 'nil'),
      ],
    };
    for (const response of [
      await as(writer, 'POST', '/triples/transaction', { ...append, dryRun: true }),
      await as(writer, 'POST', '/triples', t(base + 'l1', RDFS + 'comment', 'x', true)),
      await as(writer, 'POST', '/triples', t(base + 'P', RDFS + 'label', 'Status', true)),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(response.json().message).toBe('shapes:write scope required');
    }
    expect(await count()).toBe(stored);
    expect(
      (await as(admin, 'POST', '/triples/transaction', { ...append, dryRun: true })).statusCode,
    ).toBe(200);

    // Data: an RDF list of its own, the property and the class that the shape names.
    const data = [
      t(base + 'a', base + 'items', base + 'd1'),
      t(base + 'd1', RDF + 'first', 'x', true),
      t(base + 'd1', RDF + 'rest', RDF + 'nil'),
      t(base + 'status', RDFS + 'label', 'Status', true),
      t(base + 'Person', RDFS + 'label', 'Person', true),
    ];
    expect(
      (await as(writer, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: data }))
        .statusCode,
    ).toBe(201);
    expect(await count()).toBe(stored + data.length);
  });

  it('judges a stored object by its RDF term kind: a literal that spells a SHACL IRI does not make its subject a shape', async () => {
    const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
    // A literal, which containsShapeTriples permits; the stored term is in dtString, not in dtIri.
    const note = await as(
      writer,
      'POST',
      '/triples',
      t(base + 'lit', RDFS + 'comment', SH + 'NodeShape', true),
    );
    expect(note.statusCode).toBe(201);
    expect(
      (await as(writer, 'POST', '/triples', t(base + 'lit', base + 'name', 'Alice', true)))
        .statusCode,
    ).toBe(201);
    const deletion = {
      deleteTripleIds: [note.json().tripleId as string],
      insert: [t(base + 'lit', RDFS + 'comment', 'plain', true)],
    };
    const preview = await as(writer, 'POST', '/triples/transaction', { ...deletion, dryRun: true });
    expect(preview.statusCode).toBe(200);
    expect(
      (
        await as(writer, 'POST', '/triples/transaction', {
          ...deletion,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(200);

    // The IRI is a SHACL term: its subject is a shape, and a write to it needs shapes:write.
    expect(
      (await as(admin, 'POST', '/triples', t(base + 'iri', RDF + 'type', SH + 'NodeShape')))
        .statusCode,
    ).toBe(201);
    const refused = await as(
      writer,
      'POST',
      '/triples',
      t(base + 'iri', base + 'name', 'Bob', true),
    );
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toBe('shapes:write scope required');
  });

  it('writes one audit line for a write that Fastify refuses before the guard', async () => {
    const lines = vi.spyOn(auditLog, 'log').mockImplementation(() => undefined);
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      headers: { authorization: bearer(writer), 'content-type': 'application/json' },
      payload: '{broken',
    });
    expect(response.statusCode).toBe(400);
    const audit = auditLines(lines);
    expect(audit).toEqual([
      expect.objectContaining({
        event: 'request',
        client: writer.id,
        route: '/triples/batch',
        status: 400,
      }),
    ]);
  });

  it('refuses lists under path operators and the steps of sequences without shapes:write', async () => {
    const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
    const b = base + 'paths/';
    const list = (node: string, first: string, rest: string) => [
      t(b + node, RDF + 'first', first),
      t(b + node, RDF + 'rest', rest),
    ];
    const shapes = [
      // sh:path [ sh:alternativePath ( ex:a ex:b ) ]
      t(b + 'S1', RDF + 'type', SH + 'NodeShape'),
      t(b + 'S1', SH + 'targetClass', b + 'Thing'),
      t(b + 'S1', SH + 'property', b + 'P1'),
      t(b + 'P1', SH + 'path', b + 'n1'),
      t(b + 'P1', SH + 'maxCount', '5'),
      t(b + 'n1', SH + 'alternativePath', b + 'l1'),
      ...list('l1', b + 'a', b + 'l2'),
      ...list('l2', b + 'b', RDF + 'nil'),
      // sh:path ( ex:a [ sh:inversePath ex:c ] )
      t(b + 'S2', RDF + 'type', SH + 'NodeShape'),
      t(b + 'S2', SH + 'targetClass', b + 'Thing'),
      t(b + 'S2', SH + 'property', b + 'P2'),
      t(b + 'P2', SH + 'path', b + 'm1'),
      t(b + 'P2', SH + 'maxCount', '5'),
      ...list('m1', b + 'a', b + 'm2'),
      ...list('m2', b + 'k2', RDF + 'nil'),
      t(b + 'k2', SH + 'inversePath', b + 'c'),
    ].map((triple) =>
      triple.predicate.term === `<${SH}maxCount>` ? { ...triple, object: { term: '5' } } : triple,
    );
    const installed = await as(admin, 'POST', '/triples/batch', {
      mode: 'all-or-nothing',
      items: shapes,
    });
    expect(installed.statusCode, installed.body).toBe(201);
    const stored = await count();
    const idOf = async (subject: string, predicate: string) =>
      (
        await as(
          admin,
          'GET',
          `/triples?subjectType=uri&subjectValue=${encodeURIComponent(subject)}`,
        )
      )
        .json()
        .items.find(
          (item: { predicate: { rawValue: string } }) => item.predicate.rawValue === predicate,
        ).tripleId as string;

    const attempts = [
      // the second member of the alternative, replaced
      {
        deleteTripleIds: [await idOf(b + 'l2', RDF + 'first')],
        insert: [t(b + 'l2', RDF + 'first', b + 'x')],
      },
      // the operand of the inverse step of the sequence, replaced
      {
        deleteTripleIds: [await idOf(b + 'k2', SH + 'inversePath')],
        insert: [t(b + 'k2', SH + 'inversePath', b + 'x')],
      },
      // no SHACL term: a predicate of the shapes' lists made a list, reachable only as an rdf:first object
      {
        deleteTripleIds: [],
        insert: [t(b + 'a', RDF + 'first', b + 'x'), t(b + 'a', RDF + 'rest', RDF + 'nil')],
      },
      // no deletion: a triple on the inverse step of the sequence
      { deleteTripleIds: [], insert: [t(b + 'k2', RDFS + 'comment', 'x', true)] },
    ];
    for (const attempt of attempts) {
      const response = await as(writer, 'POST', '/triples/transaction', {
        ...attempt,
        dryRun: true,
      });
      expect(response.statusCode, JSON.stringify(attempt)).toBe(403);
      expect(response.json().message).toBe('shapes:write scope required');
    }
    expect(
      (await as(writer, 'POST', '/triples', t(b + 'l2', RDFS + 'comment', 'x', true))).statusCode,
    ).toBe(403);
    expect(await count()).toBe(stored);
    expect(
      (await as(admin, 'POST', '/triples/transaction', { ...attempts[1], dryRun: true }))
        .statusCode,
    ).toBe(200);
  });

  it("refuses HD's annotation namespace on every write route, for every client, so a shape's term kind cannot be flipped", async () => {
    const META = 'urn:healthydata:onedb:meta:';
    const XSD = 'http://www.w3.org/2001/XMLSchema#';
    // Only ex:a is targeted, and its ex:count must be an integer.
    const shape = [
      t(base + 'S', RDF + 'type', SH + 'NodeShape'),
      t(base + 'S', SH + 'targetNode', base + 'a'),
      t(base + 'S', SH + 'property', base + 'P'),
      t(base + 'P', SH + 'path', base + 'count'),
      t(base + 'P', SH + 'datatype', XSD + 'integer'),
    ];
    const installed = await as(admin, 'POST', '/triples/batch', {
      mode: 'all-or-nothing',
      items: shape,
    });
    expect(installed.statusCode).toBe(201);
    const targetNode = installed.json().items[1].triple.tripleId as string;
    const invalid = t(base + 'a', base + 'count', 'many', true);
    expect((await as(writer, 'POST', '/triples', invalid)).statusCode).toBe(400);

    // The annotation that would make the object of sh:targetNode a literal, so that ex:a is no longer targeted.
    const flip = t(
      `${META}triple:${targetNode}:object`,
      `${META}rdf-term-kind`,
      `${META}rdf-term-kind:literal`,
    );
    const stored = await count();
    const expectReserved = (response: Awaited<ReturnType<typeof as>>) => {
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().message).toBe(`The ${META} namespace is reserved for HD's own use`);
    };
    for (const client of [writer, admin]) {
      expectReserved(await as(client, 'POST', '/triples', flip));
      expectReserved(
        await as(client, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: [flip] }),
      );
      expectReserved(
        await as(client, 'POST', '/triples/transaction', {
          deleteTripleIds: [],
          insert: [flip],
          dryRun: true,
        }),
      );
      expectReserved(
        await as(client, 'POST', '/triples', t(base + 'a', `${META}rdf-term-kind`, 'x', true)),
      );
    }
    const bestEffort = await as(admin, 'POST', '/triples/batch', {
      mode: 'best-effort',
      items: [flip],
    });
    expect(bestEffort.statusCode).toBe(201);
    expect(bestEffort.json()).toMatchObject({
      succeeded: 0,
      failed: 1,
      items: [{ success: false, error: { statusCode: 400 } }],
    });
    expect(await count()).toBe(stored);
    // Still targeted, still refused.
    expect((await as(writer, 'POST', '/triples', invalid)).statusCode).toBe(400);
    expect((await as(admin, 'POST', '/validation/dataset')).json()).toMatchObject({ valid: true });

    // A string literal that looks like an IRI is a string by its table (ADR 0002): no annotation is written.
    const literal = await as(
      admin,
      'POST',
      '/triples',
      t(base + 'b', base + 'homepage', 'https://example.org/', true),
    );
    expect(literal.json().object).toEqual({
      valueListId: literal.json().objectValueListId,
      dataTypeId: 11,
      dataType: 'dtString',
      rawValue: 'https://example.org/',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:string',
      rdfTerm: '"https://example.org/"',
    });
    expect(
      (
        await as(
          admin,
          'GET',
          `/triples?subjectType=uri&subjectValue=${encodeURIComponent(`${META}triple:${literal.json().tripleId}:object`)}`,
        )
      ).json().items,
    ).toEqual([]);
    // A triple in the reserved namespace, as HD's own records would be, cannot be deleted through the API either.
    const reserved = await db.query<{ id: string }>(
      `WITH "s" AS (INSERT INTO "dtIri" ("value") VALUES ($1) RETURNING "id"),
            "v" AS (INSERT INTO "valueList" ("dataTypeId", "valueId") SELECT 14, "id" FROM "s" RETURNING "id")
       INSERT INTO "Triples" ("subjectId", "predicateId", "objectId") SELECT "v"."id", "v"."id", "v"."id" FROM "v" RETURNING "id"::text AS "id"`,
      [`${META}own-record`],
    );
    expectReserved(
      await as(admin, 'POST', '/triples/transaction', {
        deleteTripleIds: [reserved.rows[0]!.id],
        insert: [],
        dryRun: true,
      }),
    );
    expect((await as(admin, 'GET', `/triples/${reserved.rows[0]!.id}`)).statusCode).toBe(200);
  });

  it('keeps the clients of concurrent writes apart inside their transactions', async () => {
    const seen = new Map<string, Record<string, string | null>>();
    const assertWritten = core.assertWritten.bind(core);
    vi.spyOn(core, 'assertWritten').mockImplementation(async (executor: QueryExecutor, written) => {
      const inserted = await core.datasets.readByIds(executor, written.insertedIds);
      const { rows } = await executor.query<Record<string, string | null>>(
        "SELECT current_setting('hd.client', true) AS client, current_setting('hd.on_behalf_of', true) AS \"onBehalfOf\"",
      );
      for (const triple of inserted) seen.set(triple.subject.value, rows[0]!);
      return assertWritten(executor, written);
    });

    // The writes wait for each other on the validation lock, each on its own pooled connection.
    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        as(
          index % 2 ? writer : admin,
          'POST',
          '/triples',
          t(`${base}concurrent/${index}`, base + 'name', `N${index}`, true),
          { 'x-on-behalf-of': `urn:user:${index}` },
        ),
      ),
    );
    expect(responses.map((response) => response.statusCode)).toEqual(Array(12).fill(201));
    for (let index = 0; index < 12; index += 1) {
      expect(seen.get(`${base}concurrent/${index}`), String(index)).toEqual({
        client: index % 2 ? writer.id : admin.id,
        onBehalfOf: `urn:user:${index}`,
      });
    }
  });

  it('leaves nothing on the pooled connection after a transaction, committed or rolled back', async () => {
    // One connection, so the query after the transaction runs on the connection the transaction used.
    const single = new DatabaseService(parseEnv({ ...process.env, DB_POOL_MAX: '1' }));
    const settings =
      "SELECT pg_backend_pid() AS pid, current_setting('hd.client', true) AS client, current_setting('hd.on_behalf_of', true) AS \"onBehalfOf\", current_setting('application_name') AS application";
    type Settings = {
      pid: number;
      client: string | null;
      onBehalfOf: string | null;
      application: string;
    };
    const client = {
      id: 'pool-probe',
      scopes: new Set(ALL_SCOPES),
      credential: 'bearer' as const,
      onBehalfOf: 'urn:user:pool',
    };
    try {
      const inside = await runWithRequestClient(client, () =>
        single.transaction(async (executor) => (await executor.query<Settings>(settings)).rows[0]!),
      );
      expect(inside).toMatchObject({
        client: 'pool-probe',
        onBehalfOf: 'urn:user:pool',
        application: 'hd:pool-probe',
      });
      const after = (await single.query<Settings>(settings)).rows[0]!;
      expect(after.pid).toBe(inside.pid);
      expect({
        client: after.client ?? '',
        onBehalfOf: after.onBehalfOf ?? '',
        application: after.application,
      }).toEqual({ client: '', onBehalfOf: '', application: '' });

      await expect(
        runWithRequestClient(client, () =>
          single.transaction(async (executor) => {
            await executor.query(settings);
            throw new Error('roll back');
          }),
        ),
      ).rejects.toThrow();
      const afterRollback = (await single.query<Settings>(settings)).rows[0]!;
      expect(afterRollback.pid).toBe(inside.pid);
      expect({
        client: afterRollback.client ?? '',
        application: afterRollback.application,
      }).toEqual({ client: '', application: '' });
    } finally {
      await single.onModuleDestroy();
    }
  });

  it('writes the audit line with the client and x-on-behalf-of, and names both inside the transaction', async () => {
    const lines = vi.spyOn(auditLog, 'log').mockImplementation(() => undefined);
    const seen: Record<string, string | null>[] = [];
    // Runs inside the write's transaction, after the triples are written and before the commit.
    const assertWritten = core.assertWritten.bind(core);
    vi.spyOn(core, 'assertWritten').mockImplementation(async (executor: QueryExecutor, written) => {
      const { rows } = await executor.query<Record<string, string | null>>(
        "SELECT current_setting('hd.client', true) AS client, current_setting('hd.on_behalf_of', true) AS \"onBehalfOf\", current_setting('application_name') AS application, (SELECT application_name FROM pg_stat_activity WHERE pid = pg_backend_pid()) AS activity",
      );
      seen.push(rows[0]!);
      return assertWritten(executor, written);
    });

    const response = await as(
      writer,
      'POST',
      '/triples/batch',
      {
        mode: 'all-or-nothing',
        items: [t(base + 'a', base + 'name', 'A', true), t(base + 'b', base + 'name', 'B', true)],
      },
      { 'x-on-behalf-of': 'urn:user:jane' },
    );
    expect(response.statusCode).toBe(201);

    expect(seen).toEqual([
      {
        client: 'e2e-writer',
        onBehalfOf: 'urn:user:jane',
        application: 'hd:e2e-writer',
        activity: 'hd:e2e-writer',
      },
    ]);
    const audit = auditLines(lines);
    expect(audit).toEqual([
      {
        event: 'request',
        client: 'e2e-writer',
        credential: 'bearer',
        onBehalfOf: 'urn:user:jane',
        peer: '127.0.0.1',
        method: 'POST',
        route: '/triples/batch',
        status: 201,
        durationMs: expect.any(Number),
        committed: true,
        batchSize: 2,
        inserted: 2,
        failed: 0,
      },
    ]);

    // The settings are local to the transaction: the pooled connection carries nothing over.
    const after = await db.query<{ client: string | null }>(
      "SELECT current_setting('hd.client', true) AS client",
    );
    expect(after.rows[0]!.client ?? '').toBe('');
  });

  it('says in the audit line that a write committed, also when its response fails afterwards', async () => {
    const lines = vi.spyOn(auditLog, 'log').mockImplementation(() => undefined);
    // The read-back after the commit fails.
    vi.spyOn(
      triples as unknown as { readExpandedTripleById: () => Promise<never> },
      'readExpandedTripleById',
    ).mockRejectedValue(new Error('read-back failed'));
    expect(
      (await as(writer, 'POST', '/triples', t(base + 'committed', base + 'name', 'C', true)))
        .statusCode,
    ).toBe(500);
    expect(await count()).toBe(1);
    expect(auditLines(lines)).toEqual([
      expect.objectContaining({ route: '/triples', status: 500, committed: true }),
    ]);
  });

  it('says committed: false for a write refused inside its transaction or a dry run, and true after every commit', async () => {
    const lines = vi.spyOn(auditLog, 'log').mockImplementation(() => undefined);
    const shape = t(base + 'S', RDF + 'type', SH + 'NodeShape');
    // Refused inside the transaction (shapes:write, under the lock): nothing committed.
    expect((await as(writer, 'POST', '/triples', shape)).statusCode).toBe(403);
    expect(
      (await as(writer, 'POST', '/triples/batch', { mode: 'all-or-nothing', items: [shape] }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await as(writer, 'POST', '/triples/transaction', {
          deleteTripleIds: [],
          insert: [shape],
          dryRun: false,
          expectedStateHash: '0'.repeat(64),
        })
      ).statusCode,
    ).toBe(403);
    // A dry run commits nothing; its commit does.
    const append = { deleteTripleIds: [], insert: [t(base + 'tx', base + 'name', 'T', true)] };
    const preview = await as(writer, 'POST', '/triples/transaction', { ...append, dryRun: true });
    expect(preview.statusCode).toBe(200);
    expect(
      (
        await as(writer, 'POST', '/triples/transaction', {
          ...append,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(200);
    // An all-or-nothing batch whose read-back fails after the commit.
    vi.spyOn(
      triples as unknown as { readExpandedTriplesByIdsInOrder: () => Promise<never> },
      'readExpandedTriplesByIdsInOrder',
    ).mockRejectedValue(new Error('read-back failed'));
    expect(
      (
        await as(writer, 'POST', '/triples/batch', {
          mode: 'all-or-nothing',
          items: [t(base + 'rb', base + 'name', 'R', true)],
        })
      ).statusCode,
    ).toBe(500);
    expect(await count()).toBe(2);
    expect(
      auditLines(lines).map(({ route, status, committed }) => ({ route, status, committed })),
    ).toEqual([
      { route: '/triples', status: 403, committed: false },
      { route: '/triples/batch', status: 403, committed: false },
      { route: '/triples/transaction', status: 403, committed: false },
      { route: '/triples/transaction', status: 200, committed: false },
      { route: '/triples/transaction', status: 200, committed: true },
      { route: '/triples/batch', status: 500, committed: true },
    ]);
  });

  it('stops a best-effort batch before its next item when its client closes the connection (#252)', async () => {
    const lines = vi.spyOn(auditLog, 'log').mockImplementation(() => undefined);
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer();
    const { port } = server.address() as AddressInfo;
    const connections = () =>
      new Promise<number>((resolve, reject) =>
        server.getConnections((error, open) => (error ? reject(error) : resolve(open))),
      );
    // The first item waits in its transaction, before its validation, until the client is gone.
    let running!: () => void;
    const started = new Promise<void>((resolve) => {
      running = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const assertWritten = core.assertWritten.bind(core);
    vi.spyOn(core, 'assertWritten').mockImplementation(async (executor: QueryExecutor, written) => {
      running();
      await released;
      return assertWritten(executor, written);
    });

    const request = httpRequest({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/triples/batch',
      headers: { authorization: bearer(writer), 'content-type': 'application/json' },
    });
    request.on('error', () => undefined);
    request.end(
      JSON.stringify({
        mode: 'best-effort',
        items: ['first', 'second', 'third'].map((name) =>
          t(base + name, base + 'name', name, true),
        ),
      }),
    );
    try {
      await started;
      request.destroy();
      // HD has seen the connection close before the first item goes on.
      await vi.waitFor(async () => expect(await connections()).toBe(0), { timeout: 5000 });
    } finally {
      // Also when the wait fails: an item left open would hold the lock for the tests after it.
      request.destroy();
      release();
    }

    await vi.waitFor(() => expect(auditLines(lines)).toHaveLength(1), { timeout: 5000 });
    const stored = await db.query<{ value: string }>(
      'SELECT "o"."value" FROM "Triples" AS "t" INNER JOIN "valueList" AS "v" ON "v"."id" = "t"."objectId" INNER JOIN "dtString" AS "o" ON "o"."id" = "v"."valueId" AND "v"."dataTypeId" = 11',
    );
    expect(stored.rows.map(({ value }) => value)).toEqual(['first']);
    expect(auditLines(lines)).toEqual([
      expect.objectContaining({
        route: '/triples/batch',
        status: 201,
        committed: true,
        batchSize: 3,
        inserted: 1,
        failed: 0,
        notProcessed: 2,
      }),
    ]);
  });

  // #125: the subject graph is data, and learning the shape triples starts no validation.
  it('gives the subject graph of the shapes route only to a client with triples:read, without a validation run', async () => {
    expect(
      (
        await as(
          writer,
          'POST',
          '/triples',
          t(base + 'patient', base + 'note', 'confidential', true),
        )
      ).statusCode,
    ).toBe(201);
    const subjectId = (
      await db.query<{ id: string }>(
        `SELECT "v"."id"::text AS "id" FROM "valueList" AS "v" INNER JOIN "dtIri" AS "s" ON "s"."id" = "v"."valueId" WHERE "v"."dataTypeId" = 14 AND "s"."value" = $1`,
        [base + 'patient'],
      )
    ).rows[0]!.id;
    const validations = vi.spyOn(core, 'validate');

    const warnings = vi.spyOn(auditLog, 'warn').mockImplementation(() => undefined);
    const refused = await as(
      validationReader,
      'GET',
      `/validation/subjects/${subjectId}/shapes?includeGraph=true`,
      undefined,
      { 'x-on-behalf-of': 'urn:user:7' },
    );
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toBe('triples:read scope required');
    // Logged as the guard logs a missing scope.
    const refusals = auditLines(warnings);
    expect(refusals).toEqual([
      expect.objectContaining({
        event: 'refused',
        status: 403,
        reason: 'missing triples:read',
        client: 'e2e-validation-reader',
        onBehalfOf: 'urn:user:7',
        route: '/validation/subjects/:subjectValueListId/shapes',
      }),
    ]);
    expect(
      (await as(validationReader, 'GET', `/validation/subjects/${subjectId}/shapes`)).json(),
    ).toEqual({ shapes: [] });
    const allowed = await as(
      reader,
      'GET',
      `/validation/subjects/${subjectId}/shapes?includeGraph=true`,
    );
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().triples).toHaveLength(1);
    expect(validations).not.toHaveBeenCalled();
  });

  it('reads the same shape triples as the validation worker collects, in the orders a client stores them', async () => {
    const prefixes = `@prefix sh: <http://www.w3.org/ns/shacl#>. @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>. @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. @prefix ex: <${base}shapes/>.`;
    const store = async (turtle: string) => {
      const items = new Parser().parse(prefixes + turtle).map((quad) => ({
        subject: iri(quad.subject.value),
        predicate: iri(quad.predicate.value),
        object:
          quad.object.termType !== 'Literal'
            ? iri(quad.object.value)
            : quad.object.datatype.value.endsWith('#string')
              ? { term: JSON.stringify(quad.object.value) }
              : { term: `${JSON.stringify(quad.object.value)}^^<${quad.object.datatype.value}>` },
      }));
      expect(
        (await as(admin, 'POST', '/triples/batch', { mode: 'all-or-nothing', items })).statusCode,
      ).toBe(201);
    };
    // Each batch is stored in its order: a class hierarchy before the shape on the same IRI, and
    // path nodes and lists before the shapes that name them, as N3.js emits paths with operators.
    await store(
      'ex:Patient rdfs:subClassOf ex:Person. ex:data1 a ex:Person. ex:list1 rdf:first ex:x; rdf:rest rdf:nil.',
    );
    await store(`
      ex:alt sh:alternativePath ex:al1. ex:al1 rdf:first ex:a; rdf:rest ex:al2. ex:al2 rdf:first ex:b; rdf:rest rdf:nil.
      ex:zom sh:zeroOrMorePath ex:c. ex:inv sh:inversePath ex:d.
      ex:seq rdf:first ex:alt; rdf:rest ex:seq2. ex:seq2 rdf:first ex:zom; rdf:rest ex:seq3. ex:seq3 rdf:first ex:inv; rdf:rest rdf:nil.
      ex:or1 rdf:first ex:O1; rdf:rest rdf:nil. ex:ig1 rdf:first rdf:type; rdf:rest rdf:nil.
      ex:shared rdf:first ex:M; rdf:rest rdf:nil. ex:in1 rdf:first "x"; rdf:rest rdf:nil.
      ex:Patient a sh:NodeShape; sh:targetClass ex:Patient; sh:property ex:P; sh:or ex:or1; sh:node ex:N; sh:not ex:Not; sh:closed false; sh:ignoredProperties ex:ig1.
      ex:P sh:path ex:seq; sh:qualifiedValueShape ex:Q; sh:qualifiedMinCount 0.
      ex:T sh:targetClass ex:Other; sh:in ex:shared. ex:U sh:targetClass ex:Other; sh:and ex:shared. ex:V sh:targetClass ex:Other; sh:in ex:in1.
      ex:in1 sh:node ex:N2.
      ex:O1 rdfs:label "O1". ex:M rdfs:label "M". ex:N rdfs:label "N". ex:N2 rdfs:label "N2". ex:Not rdfs:label "Not". ex:Q rdfs:label "Q".
      ex:report a sh:ValidationReport; sh:conforms true. ex:onto sh:declare ex:decl. ex:decl sh:prefix "ex".`);

    const fromWorker =
      (await core.validate(await datasets.read(db), { inspect: true })).shapeTriples ?? [];
    const read = await datasets.readShapeTriples(1000, db);
    expect(read.map((triple) => triple.id)).toEqual(
      fromWorker.map((triple) => triple.id).sort((a, b) => Number(a) - Number(b)),
    );
    // As the route reads them: both phases in one read-only snapshot.
    const transactions = vi.spyOn(db, 'transaction');
    expect((await datasets.readShapeTriples(1000)).map((triple) => triple.id)).toEqual(
      read.map((triple) => triple.id),
    );
    expect(transactions).toHaveBeenCalledWith(expect.any(Function), { readOnlySnapshot: true });
    const subjects = new Set(
      read.map((triple) => triple.subject.value.slice((base + 'shapes/').length)),
    );
    // Reached only by reference, through a path node stored first, or through a shared list.
    for (const node of [
      'O1',
      'M',
      'N',
      'N2',
      'Not',
      'Q',
      'alt',
      'al1',
      'al2',
      'seq',
      'seq2',
      'seq3',
      'zom',
      'inv',
      'ig1',
      'or1',
      'Patient',
    ])
      expect(subjects).toContain(node);
    for (const node of ['data1', 'list1', 'report', 'onto', 'decl'])
      expect(subjects).not.toContain(node);
  });

  it('reads at most the limit of structure triples, the lists of data included, as a full read', async () => {
    const items = [
      [base + 'limit/S', RDF + 'type', SH + 'NodeShape'],
      [base + 'limit/S', SH + 'targetClass', base + 'limit/A'],
      [base + 'limit/list', RDF + 'first', base + 'limit/x'],
      [base + 'limit/list', RDF + 'rest', RDF + 'nil'],
    ].map(([s, p, o]) => t(s!, p!, o!));
    expect(
      (await as(admin, 'POST', '/triples/batch', { mode: 'all-or-nothing', items })).statusCode,
    ).toBe(201);
    // Four structure triples: the type, the target and the data list's two.
    expect((await datasets.readShapeTriples(4, db)).map((triple) => triple.subject.value)).toEqual([
      base + 'limit/S',
      base + 'limit/S',
    ]);
    await expect(datasets.readShapeTriples(3, db)).rejects.toMatchObject({
      response: { code: 'ValidationResourceLimit', retryable: false },
    });
  });

  it('lets a client with triples:write write data', async () => {
    expect(
      (await as(writer, 'POST', '/triples', t(base + 'a', base + 'name', 'A', true))).statusCode,
    ).toBe(201);
    expect(await count()).toBe(1);
  });
});

// A client without shapes:write cannot change what the shapes mean with a triple outside them: the
// validator turns only the RDF lists and paths of the shapes into blank nodes (#115), and an RDF list
// in data stays an IRI, also in a report (#75).
describe.each([
  ['full', 'false'],
  ['incremental', 'true'],
])('The structure of the shapes against PostgreSQL (%s validation)', (_mode, incremental) => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  const ex = 'https://structure.e2e/';
  const as = (client: TestClient, method: 'GET' | 'POST', url: string, payload?: object) =>
    app.inject({
      method,
      url,
      headers: { authorization: bearer(client) },
      ...(payload ? { payload } : {}),
    });
  const batch = (client: TestClient, items: object[]) =>
    as(client, 'POST', '/triples/batch', { mode: 'all-or-nothing', items });
  const count = (n: string) => ({
    subject: iri(ex + n.split(' ')[0]!),
    predicate: iri(SH + n.split(' ')[1]!),
    object: { term: n.split(' ')[2]! },
  });

  beforeAll(async () => {
    process.env.SHACL_INCREMENTAL_VALIDATION = incremental;
    ({ app, db } = await startTestApp({ clients: [reader, writer, admin], authenticate: false }));
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
    delete process.env.SHACL_INCREMENTAL_VALIDATION;
    configureTestAuthEnv();
  });

  // The shape of docs/api/api-layer.md, "Storing shapes": an observation has one status, final or
  // amended.
  const shape = [
    t(ex + 'ObservationShape', RDF + 'type', SH + 'NodeShape'),
    t(ex + 'ObservationShape', SH + 'targetClass', ex + 'Observation'),
    t(ex + 'ObservationShape', SH + 'property', ex + 'ObservationShape-status'),
    t(ex + 'ObservationShape-status', SH + 'path', ex + 'status'),
    count('ObservationShape-status minCount 1'),
    count('ObservationShape-status maxCount 1'),
    t(ex + 'ObservationShape-status', SH + 'in', ex + 'ObservationShape-status-in-1'),
    t(ex + 'ObservationShape-status-in-1', RDF + 'first', 'final', true),
    t(ex + 'ObservationShape-status-in-1', RDF + 'rest', ex + 'ObservationShape-status-in-2'),
    t(ex + 'ObservationShape-status-in-2', RDF + 'first', 'amended', true),
    t(ex + 'ObservationShape-status-in-2', RDF + 'rest', RDF + 'nil'),
  ];
  const bogus = [
    t(ex + 'obs1', RDF + 'type', ex + 'Observation'),
    t(ex + 'obs1', ex + 'status', 'bogus', true),
  ];

  // The planted triple must matter for the data: the observations are typed through a subclass in the
  // rdfs:subClassOf case. In incremental mode a write with an RDF list in data validates in full.
  it.each([
    ['rdf:type', RDF + 'type', ex + 'Observation'],
    ['rdfs:subClassOf', 'http://www.w3.org/2000/01/rdf-schema#subClassOf', ex + 'LabObservation'],
  ])(
    'keeps refusing invalid data after a client without shapes:write writes a list triple on %s',
    async (_name, node, type) => {
      const subclass = t(
        ex + 'LabObservation',
        'http://www.w3.org/2000/01/rdf-schema#subClassOf',
        ex + 'Observation',
      );
      expect((await batch(admin, [...shape, subclass])).statusCode).toBe(201);
      expect(
        (
          await batch(writer, [
            t(ex + 'obs0', RDF + 'type', type),
            t(ex + 'obs0', ex + 'status', 'final', true),
          ])
        ).statusCode,
      ).toBe(201);
      const bogusOf = (subject: string) => [
        t(ex + subject, RDF + 'type', type),
        t(ex + subject, ex + 'status', 'bogus', true),
      ];
      expect((await batch(writer, bogusOf('obs1'))).statusCode).toBe(400);

      expect(
        (await as(writer, 'POST', '/triples', t(node, RDF + 'first', 'x', true))).statusCode,
      ).toBe(201);
      for (const items of [
        bogusOf('obs1'),
        // An RDF list in data makes the write a shape change, which validates in full in either mode.
        [
          ...bogusOf('obs2'),
          t(ex + 'list', RDF + 'first', ex + 'x'),
          t(ex + 'list', RDF + 'rest', RDF + 'nil'),
        ],
      ]) {
        const refused = await batch(writer, items);
        expect(refused.statusCode).toBe(400);
        expect(refused.json().errors.map((error: { code: string }) => error.code)).toEqual([
          'InViolation',
        ]);
      }
      const audit = await as(admin, 'POST', '/validation/dataset');
      expect(audit.json()).toMatchObject({
        valid: true,
        errors: [],
        appliedShapeIds: [ex + 'ObservationShape'],
      });
    },
  );

  // A list planted on a predicate before a shape names it as its path turned the path into the planted
  // sequence, and data that lacked the predicate passed (#163). The shape write is refused instead.
  const planted = [
    t(ex + 'status', RDF + 'first', ex + 'a'),
    t(ex + 'status', RDF + 'rest', ex + 'l2'),
    t(ex + 'l2', RDF + 'first', ex + 'b'),
    t(ex + 'l2', RDF + 'rest', RDF + 'nil'),
  ];
  const takeover = (
    response: { statusCode: number; json: () => { code?: string; message: string } },
    node: string,
  ) => {
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'InvalidShapesGraph' });
    expect(response.json().message).toContain(
      `would take over RDF list or path triples that this write did not send, stored on ${ex}${node}`,
    );
  };

  it('refuses a shape write that takes over a list planted on its path (the steps of the issue)', async () => {
    expect((await batch(writer, planted)).statusCode).toBe(201);
    takeover(await batch(admin, shape), 'status');
    // Nothing of the shape was stored, so the planted sequence checks nothing.
    expect(
      (
        await batch(writer, [
          t(ex + 'obs1', RDF + 'type', ex + 'Observation'),
          t(ex + 'obs1', ex + 'a', ex + 'x'),
          t(ex + 'x', ex + 'b', 'final', true),
        ])
      ).statusCode,
    ).toBe(201);
    const audit = await as(admin, 'POST', '/validation/dataset');
    expect(audit.json()).toMatchObject({ valid: true, appliedShapeIds: [] });
  });

  it('refuses the takeover in the dry run of a transaction', async () => {
    expect((await batch(writer, planted)).statusCode).toBe(201);
    takeover(
      await as(admin, 'POST', '/triples/transaction', {
        deleteTripleIds: [],
        insert: shape,
        dryRun: true,
      }),
      'status',
    );
  });

  it('refuses a takeover deeper in a path that the write builds', async () => {
    expect((await batch(writer, planted)).statusCode).toBe(201);
    // The write's own sequence names the planted node as its first step, which would make it a nested sequence.
    const sequence = shape.map((triple) =>
      triple.predicate.term === `<${SH}path>`
        ? t(ex + 'ObservationShape-status', SH + 'path', ex + 'seq')
        : triple,
    );
    takeover(
      await batch(admin, [
        ...sequence,
        t(ex + 'seq', RDF + 'first', ex + 'status'),
        t(ex + 'seq', RDF + 'rest', ex + 'seq2'),
        t(ex + 'seq2', RDF + 'first', ex + 'q'),
        t(ex + 'seq2', RDF + 'rest', RDF + 'nil'),
      ]),
      'status',
    );
  });

  it('accepts a shape that sends the list triples with it, a shape sent again, and a shape replaced in a transaction', async () => {
    expect((await batch(admin, shape)).statusCode).toBe(201);
    expect((await batch(admin, shape)).statusCode).toBe(201);
    const listed = await as(
      admin,
      'GET',
      `/triples?subjectType=uri&subjectValue=${encodeURIComponent(ex + 'ObservationShape-status')}&limit=100`,
    );
    const pathTriple = (
      listed.json().items as Array<{ tripleId: string; predicate: { rawValue: string } }>
    ).find((item) => item.predicate.rawValue === SH + 'path')!;
    const replaced = await as(admin, 'POST', '/triples/transaction', {
      deleteTripleIds: [pathTriple.tripleId],
      insert: [t(ex + 'ObservationShape-status', SH + 'path', ex + 'status')],
      dryRun: true,
    });
    expect(replaced.statusCode, replaced.body).toBe(200);
  });

  it('accepts a shape write that sends a stored list again as its own, in a dry run and in a commit', async () => {
    expect((await batch(writer, planted)).statusCode).toBe(201);
    // In the dry run the sent triples are planned beside the stored ones; they still count as sent.
    const dryRun = await as(admin, 'POST', '/triples/transaction', {
      deleteTripleIds: [],
      insert: [...shape, ...planted],
      dryRun: true,
    });
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    expect((await batch(admin, [...shape, ...planted])).statusCode).toBe(201);
  });

  it('refuses a takeover of a list planted on the node that sh:in names, also on POST /triples', async () => {
    const list = [
      t(ex + 'plantedList', RDF + 'first', 'bogus', true),
      t(ex + 'plantedList', RDF + 'rest', RDF + 'nil'),
    ];
    expect((await batch(writer, list)).statusCode).toBe(201);
    const withoutIn = shape.filter(
      (triple) =>
        triple.predicate.term !== `<${SH}in>` && !triple.subject.term.includes('status-in-'),
    );
    takeover(
      await batch(admin, [
        ...withoutIn,
        t(ex + 'ObservationShape-status', SH + 'in', ex + 'plantedList'),
      ]),
      'plantedList',
    );
    expect((await batch(admin, withoutIn)).statusCode).toBe(201);
    takeover(
      await as(
        admin,
        'POST',
        '/triples',
        t(ex + 'ObservationShape-status', SH + 'in', ex + 'plantedList'),
      ),
      'plantedList',
    );
    // Triples with the literal subject "plantedList" would be other triples, and a write refuses a
    // literal subject (ADR 0009).
    const literalCopies = [
      {
        subject: { type: 'string', value: ex + 'plantedList' },
        predicate: iri(RDF + 'first'),
        object: { term: JSON.stringify('bogus') },
      },
      {
        subject: { type: 'string', value: ex + 'plantedList' },
        predicate: iri(RDF + 'rest'),
        object: iri(RDF + 'nil'),
      },
    ];
    const copies = await batch(admin, [
      t(ex + 'ObservationShape-status', SH + 'in', ex + 'plantedList'),
      ...literalCopies,
    ]);
    expect(copies.statusCode).toBe(400);
    expect(copies.json().message).toBe(
      'subject must be an IRI; only the object of a triple can be a literal',
    );
  });

  it('accepts a shape write with its own list beside list triples of a literal subject with the same text', async () => {
    // A literal subject stored before ADR 0009.
    const literal = { type: 'string', value: ex + 'ownList' } as const;
    await storeTripleBelowTheApi(
      app,
      literal,
      { type: 'uri', value: RDF + 'first' },
      { type: 'string', value: 'bogus' },
    );
    await storeTripleBelowTheApi(
      app,
      literal,
      { type: 'uri', value: RDF + 'rest' },
      { type: 'uri', value: RDF + 'nil' },
    );
    const withoutIn = shape.filter(
      (triple) =>
        triple.predicate.term !== `<${SH}in>` && !triple.subject.term.includes('status-in-'),
    );
    const own = [
      t(ex + 'ObservationShape-status', SH + 'in', ex + 'ownList'),
      t(ex + 'ownList', RDF + 'first', 'final', true),
      t(ex + 'ownList', RDF + 'rest', RDF + 'nil'),
    ];
    const response = await batch(admin, [...withoutIn, ...own]);
    expect(response.statusCode, response.body).toBe(201);
    expect((await batch(writer, bogus)).statusCode).toBe(400);
  });

  // A stored triple sent again was there before the write: the list it names was already part of the
  // shapes, and its triples are not taken over (the insert returns the stored triple's ID).
  it('accepts a write that sends only the triple naming a stored list again, on every route', async () => {
    expect((await batch(admin, shape)).statusCode).toBe(201);
    const inTriple = t(
      ex + 'ObservationShape-status',
      SH + 'in',
      ex + 'ObservationShape-status-in-1',
    );
    const again = await batch(admin, [inTriple, count('ObservationShape-status maxCount 1')]);
    expect(again.statusCode, again.body).toBe(201);
    expect((await as(admin, 'POST', '/triples', inTriple)).statusCode).toBe(201);
    const dryRun = await as(admin, 'POST', '/triples/transaction', {
      deleteTripleIds: [],
      insert: [inTriple],
      dryRun: true,
    });
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    const commit = await as(admin, 'POST', '/triples/transaction', {
      deleteTripleIds: [],
      insert: [inTriple],
      dryRun: false,
      expectedStateHash: dryRun.json().expectedStateHash,
    });
    expect(commit.statusCode, commit.body).toBe(200);
  });

  it('accepts a transaction that deletes the triple naming a list and inserts it again, as a dry run and as a commit', async () => {
    expect((await batch(admin, shape)).statusCode).toBe(201);
    const listed = await as(
      admin,
      'GET',
      `/triples?subjectType=uri&subjectValue=${encodeURIComponent(ex + 'ObservationShape-status')}&limit=100`,
    );
    const inId = (
      listed.json().items as Array<{ tripleId: string; predicate: { rawValue: string } }>
    ).find((item) => item.predicate.rawValue === SH + 'in')!.tripleId;
    const body = {
      deleteTripleIds: [inId],
      insert: [t(ex + 'ObservationShape-status', SH + 'in', ex + 'ObservationShape-status-in-1')],
    };
    const dryRun = await as(admin, 'POST', '/triples/transaction', { ...body, dryRun: true });
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    const commit = await as(admin, 'POST', '/triples/transaction', {
      ...body,
      dryRun: false,
      expectedStateHash: dryRun.json().expectedStateHash,
    });
    expect(commit.statusCode, commit.body).toBe(200);
    expect((await batch(writer, bogus)).statusCode).toBe(400);
  });

  it('refuses data that uses a node of a list of the shapes as a predicate', async () => {
    expect((await batch(admin, shape)).statusCode).toBe(201);
    const refused = await as(
      writer,
      'POST',
      '/triples',
      t(ex + 'a', ex + 'ObservationShape-status-in-1', 'x', true),
    );
    expect(refused.statusCode).toBe(400);
    expect(refused.json().message).toMatch(/used as a predicate/);
  });

  it('reports a result on an RDF list node of the data under its IRI, also for the subject route', async () => {
    const warn = [
      t(ex + 'S', RDF + 'type', SH + 'NodeShape'),
      t(ex + 'S', SH + 'targetClass', ex + 'A'),
      t(ex + 'S', SH + 'property', ex + 'S-name'),
      t(ex + 'S-name', SH + 'path', ex + 'name'),
      t(ex + 'S-name', SH + 'severity', SH + 'Warning'),
      count('S-name minCount 1'),
    ];
    expect((await batch(admin, warn)).statusCode).toBe(201);
    const item = [
      t(ex + 'item', RDF + 'first', ex + 'x'),
      t(ex + 'item', RDF + 'rest', RDF + 'nil'),
      t(ex + 'item', RDF + 'type', ex + 'A'),
    ];
    const written = await as(admin, 'POST', '/triples/batch', {
      mode: 'all-or-nothing',
      items: item,
    });
    expect(written.statusCode).toBe(201);
    const subjectId = (
      written.json().items as Array<{ triple: { subjectValueListId: string } }>
    )[0]!.triple.subjectValueListId;
    const resolved = await as(admin, 'POST', `/validation/subjects/${subjectId}/resolved`);
    expect(resolved.statusCode).toBe(200);
    expect(
      resolved.json().warnings.map((warning: { focusNode: string }) => warning.focusNode),
    ).toEqual([ex + 'item']);
  });
});
