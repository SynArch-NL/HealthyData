import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { CoreDatasetRepository } from '../src/validation/shacl/core-dataset';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const iri = (value: string) => ({ term: '<' + value + '>' });
const t = (s: string, p: string, o: string, literal = false) => ({
  subject: iri(s),
  predicate: iri(p),
  object: literal ? { term: JSON.stringify(o) } : iri(o),
});
const base = 'https://incremental.e2e/',
  SH = 'http://www.w3.org/ns/shacl#',
  RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

describe('Incremental validation of writes', () => {
  let app: NestFastifyApplication, db: DatabaseService, datasets: CoreDatasetRepository;
  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    process.env.SHACL_INCREMENTAL_VALIDATION = 'true';
    const module = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    authenticateAsTestClient(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = module.get(DatabaseService);
    datasets = module.get(CoreDatasetRepository);
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
    delete process.env.SHACL_INCREMENTAL_VALIDATION;
  });
  const batch = async (items: unknown[], mode = 'all-or-nothing') =>
    app.inject({ method: 'POST', url: '/triples/batch', payload: { mode, items } });
  const mutate = async (body: object) =>
    app.inject({ method: 'POST', url: '/triples/transaction', payload: body });
  const tripleId = async (s: string, p: string) => {
    const response = await app.inject({
      method: 'GET',
      url: `/triples?subjectType=uri&subjectValue=${encodeURIComponent(s)}&limit=100`,
    });
    return response
      .json()
      .items.find((item: { predicate: { rawValue: string } }) => item.predicate.rawValue === p)
      .tripleId as string;
  };
  const linkShape = [
    t(base + 'S', RDF + 'type', SH + 'NodeShape'),
    t(base + 'S', SH + 'targetSubjectsOf', base + 'link'),
    t(base + 'S', SH + 'property', base + 'P'),
    t(base + 'P', SH + 'path', base + 'link'),
    t(base + 'P', SH + 'class', base + 'Person'),
  ];

  it('reports itself in the capabilities', async () => {
    expect(
      (await app.inject({ method: 'GET', url: '/validation/capabilities' })).json(),
    ).toMatchObject({ incrementalValidation: true });
  });

  it('catches an indirect effect: removing the type of a node that another node must refer to as a Person', async () => {
    expect((await batch(linkShape)).statusCode).toBe(201);
    expect(
      (
        await batch([
          t(base + 'p', RDF + 'type', base + 'Person'),
          t(base + 'x', base + 'link', base + 'p'),
        ])
      ).statusCode,
    ).toBe(201);
    const request = { deleteTripleIds: [await tripleId(base + 'p', RDF + 'type')], insert: [] };
    const preview = await mutate({ ...request, dryRun: true });
    expect(preview.json().validation).toMatchObject({
      valid: false,
      errors: [expect.objectContaining({ focusNode: base + 'x' })],
    });
    expect(
      (
        await mutate({
          ...request,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json().valid).toBe(
      true,
    );
  });

  it('validates an unrelated change without reading the whole dataset', async () => {
    expect((await batch(linkShape)).statusCode).toBe(201);
    expect(
      (
        await batch([
          t(base + 'p', RDF + 'type', base + 'Person'),
          t(base + 'x', base + 'link', base + 'p'),
          t(base + 'p', base + 'name', 'old', true),
        ])
      ).statusCode,
    ).toBe(201);
    const read = vi.spyOn(datasets, 'read');
    try {
      const request = {
        deleteTripleIds: [await tripleId(base + 'p', base + 'name')],
        insert: [t(base + 'p', base + 'name', 'new', true)],
      };
      const preview = await mutate({ ...request, dryRun: true });
      expect(preview.json().validation.valid).toBe(true);
      expect(
        (
          await mutate({
            ...request,
            dryRun: false,
            expectedStateHash: preview.json().expectedStateHash,
          })
        ).statusCode,
      ).toBe(200);
      // The shapes were already known from the batches; nothing needed the whole dataset.
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it('keeps a stored literal that looks like an IRI a literal, in targeted reads too', async () => {
    const literalShape = [
      t(base + 'L', RDF + 'type', SH + 'NodeShape'),
      t(base + 'L', SH + 'targetSubjectsOf', base + 'label'),
      t(base + 'L', SH + 'property', base + 'LP'),
      t(base + 'LP', SH + 'path', base + 'label'),
      t(base + 'LP', SH + 'nodeKind', SH + 'Literal'),
    ];
    expect((await batch(literalShape)).statusCode).toBe(201);
    expect(
      (await batch([t(base + 'x', base + 'label', 'https://looks.like/an-iri', true)])).statusCode,
    ).toBe(201);
    // A write next to it reads the stored label; its table (dtString) makes it a literal.
    expect((await batch([t(base + 'x', base + 'other', 'value', true)])).statusCode).toBe(201);
    const request = {
      deleteTripleIds: [await tripleId(base + 'x', base + 'label')],
      insert: [t(base + 'x', base + 'label', 'https://looks.like/another-iri', true)],
    };
    const preview = await mutate({ ...request, dryRun: true });
    expect(preview.json().validation.valid).toBe(true);
    expect(
      (
        await mutate({
          ...request,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(200);
    expect((await batch([t(base + 'y', base + 'label', base + 'an-iri')])).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json().valid).toBe(
      true,
    );
  });

  it('falls back to a full validation when a write adds a shape that existing data violates', async () => {
    expect((await batch([t(base + 'x', base + 'link', base + 'q')])).statusCode).toBe(201);
    expect((await batch(linkShape)).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json().valid).toBe(
      true,
    );
  });

  it('keeps the transaction contract: stale hashes, missing triples, and rollback', async () => {
    expect((await batch(linkShape)).statusCode).toBe(201);
    expect((await batch([t(base + 'p', RDF + 'type', base + 'Person')])).statusCode).toBe(201);
    const request = { deleteTripleIds: [], insert: [t(base + 'y', base + 'link', base + 'p')] };
    const preview = await mutate({ ...request, dryRun: true });
    expect(preview.json().validation.valid).toBe(true);
    expect(
      (await mutate({ ...request, dryRun: false, expectedStateHash: '0'.repeat(64) })).statusCode,
    ).toBe(409);
    expect(
      (await mutate({ deleteTripleIds: ['999999999'], insert: [], dryRun: true })).statusCode,
    ).toBe(409);
    const invalid = {
      deleteTripleIds: [],
      insert: [t(base + 'z', base + 'link', base + 'nobody')],
    };
    const invalidPreview = await mutate({ ...invalid, dryRun: true });
    expect(invalidPreview.json().validation.valid).toBe(false);
    expect(
      (
        await mutate({
          ...invalid,
          dryRun: false,
          expectedStateHash: invalidPreview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await mutate({
          ...request,
          dryRun: false,
          expectedStateHash: preview.json().expectedStateHash,
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json().valid).toBe(
      true,
    );
  });
});
