import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const iri = (value: string) => ({ term: '<' + value + '>' });
const t = (s: string, p: string, o: string) => ({
  subject: iri(s),
  predicate: iri(p),
  object: iri(o),
});
const base = 'https://incremental-limit.e2e/',
  SH = 'http://www.w3.org/ns/shacl#',
  RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

describe('Incremental validation keeps the triple limit', () => {
  let app: NestFastifyApplication, db: DatabaseService;
  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    process.env.SHACL_INCREMENTAL_VALIDATION = 'true';
    process.env.SHACL_MAX_DATA_TRIPLES = '12';
    const module = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    authenticateAsTestClient(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = module.get(DatabaseService);
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
    delete process.env.SHACL_INCREMENTAL_VALIDATION;
    delete process.env.SHACL_MAX_DATA_TRIPLES;
  });
  const batch = async (items: unknown[]) =>
    app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: { mode: 'all-or-nothing', items },
    });

  it('refuses a write or a dry run that would bring the dataset above the limit', async () => {
    const shape = [
      t(base + 'S', RDF + 'type', SH + 'NodeShape'),
      t(base + 'S', SH + 'targetSubjectsOf', base + 'link'),
      t(base + 'S', SH + 'property', base + 'P'),
      t(base + 'P', SH + 'path', base + 'link'),
      t(base + 'P', SH + 'class', base + 'Person'),
    ];
    expect((await batch(shape)).statusCode).toBe(201);
    const people = ['a', 'b', 'c'].flatMap((name) => [
      t(base + name, RDF + 'type', base + 'Person'),
      t(base + 'x', base + 'link', base + name),
    ]);
    expect((await batch(people)).statusCode).toBe(201);
    // 11 triples are stored; a dry run that adds two would give 13.
    const preview = await app.inject({
      method: 'POST',
      url: '/triples/transaction',
      payload: {
        deleteTripleIds: [],
        insert: [
          t(base + 'd', RDF + 'type', base + 'Person'),
          t(base + 'y', base + 'link', base + 'd'),
        ],
        dryRun: true,
      },
    });
    expect(preview.statusCode).toBe(503);
    expect(preview.json()).toMatchObject({ code: 'ValidationResourceLimit' });
    const refused = await batch([
      t(base + 'd', RDF + 'type', base + 'Person'),
      t(base + 'y', base + 'link', base + 'd'),
    ]);
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toMatchObject({ code: 'ValidationResourceLimit' });
    expect((await batch([t(base + 'd', RDF + 'type', base + 'Person')])).statusCode).toBe(201);
  });
});
