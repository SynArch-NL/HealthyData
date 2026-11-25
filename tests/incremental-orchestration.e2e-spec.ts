import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import { configureOneDbTestEnv, ensureOneDbTestDatabase, ensureOneDbTestSchema, resetOneDbTestData } from './onedb-test-db';

/*
 * The decisions of `CoreValidationService.validateChange` with incremental validation on, against the
 * database: when it falls back to a full validation, and which shapes it validates with. Two instances
 * share the database, as two HD processes do; each keeps the shapes it last read.
 */

const base = 'https://incremental-orchestration.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

type Term = { term: string };
const iri = (value: string): Term => ({ term: `<${value}>` });
const literal = (value: string, datatype = XSD + 'string'): Term => ({ term: `${JSON.stringify(value)}^^<${datatype}>` });
const triple = (s: string, p: string, o: Term) => ({ subject: iri(base + s), predicate: iri(p.startsWith('http') ? p : base + p), object: o });
const node = (name: string) => iri(base + name);

describe('Incremental validation decides against the stored shapes', () => {
  const apps: NestFastifyApplication[] = [];
  let db: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    process.env.SHACL_INCREMENTAL_VALIDATION = 'true';
    await ensureOneDbTestDatabase();
    for (let instance = 0; instance < 2; instance += 1) {
      const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
      const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
      configureHttpApp(app, { enableSwagger: false });
      authenticateAsTestClient(app);
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      apps.push(app);
      db ??= module.get(DatabaseService);
    }
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    for (const app of apps) await app.close();
    delete process.env.SHACL_INCREMENTAL_VALIDATION;
  });

  const write = (app: NestFastifyApplication, items: object[]) =>
    app.inject({ method: 'POST', url: '/triples/batch', payload: { mode: 'all-or-nothing', items } });
  const dryRun = (app: NestFastifyApplication, insert: object[]) =>
    app.inject({ method: 'POST', url: '/triples/transaction', payload: { deleteTripleIds: [], insert, dryRun: true } });
  /** A shape for the ex:name of the instances of ex:A, with the given parameters of its property shape. */
  const nameShape = (constraint: Array<[string, Term]>) => [
    triple('S', RDF + 'type', iri(SH + 'NodeShape')),
    triple('S', SH + 'targetClass', node('A')),
    triple('S', SH + 'property', node('P')),
    triple('P', SH + 'path', node('name')),
    ...constraint.map(([parameter, value]) => triple('P', SH + parameter, value)),
  ];

  // Shapes whose reads have no bound give no read patterns: a validation of only the affected nodes
  // would find none and accept the write.
  it('validates a write in full when the shapes read without bound', async () => {
    const [app] = apps;
    expect((await write(app!, [
      triple('S', RDF + 'type', iri(SH + 'NodeShape')),
      triple('S', SH + 'targetClass', node('A')),
      triple('S', SH + 'property', node('P')),
      triple('P', SH + 'path', node('path')),
      triple('path', SH + 'oneOrMorePath', node('p')),
      triple('P', SH + 'class', node('B')),
    ])).statusCode).toBe(201);
    expect((await write(app!, [triple('a', RDF + 'type', node('A'))])).statusCode).toBe(201);
    const refused = await write(app!, [triple('a', 'p', node('x'))]);
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json().errors).toEqual([expect.objectContaining({ code: 'ClassMismatch', focusNode: base + 'a' })]);
  });

  // An instance keeps the shapes it last read, with a fingerprint of the stored shapes. Another
  // instance that changes the shapes changes the fingerprint, so the first one reads them again.
  it('validates with the shapes that another instance changed', async () => {
    const [first, second] = apps;
    expect((await write(first!, nameShape([['datatype', iri(XSD + 'string')]]))).statusCode).toBe(201);
    expect((await write(first!, [triple('a', RDF + 'type', node('A')), triple('a', 'name', literal('Ann'))])).statusCode).toBe(201);
    expect((await write(second!, [triple('P', SH + 'minCount', literal('1', XSD + 'integer'))])).statusCode).toBe(201);
    const refused = await write(first!, [triple('b', RDF + 'type', node('A'))]);
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json().errors).toEqual([expect.objectContaining({ code: 'MinCountViolation', focusNode: base + 'b' })]);
    const planned = await dryRun(first!, [triple('c', RDF + 'type', node('A'))]);
    expect(planned.json().validation).toMatchObject({ valid: false, errors: [expect.objectContaining({ code: 'MinCountViolation' })] });
  });

  // A shape write that fails validation is rolled back; the shapes it tried are not the stored ones.
  it('validates a data write after a failed shape write with the stored shapes', async () => {
    const [app] = apps;
    expect((await write(app!, nameShape([['datatype', iri(XSD + 'string')]]))).statusCode).toBe(201);
    expect((await write(app!, [triple('a', RDF + 'type', node('A'))])).statusCode).toBe(201);
    const failed = await write(app!, [triple('P', SH + 'minCount', literal('1', XSD + 'integer'))]);
    expect(failed.statusCode, failed.body).toBe(400);
    expect((await write(app!, [triple('b', RDF + 'type', node('A'))])).statusCode).toBe(201);
    expect((await write(app!, [triple('b', 'name', literal('1', XSD + 'integer'))])).statusCode).toBe(400);
  });

  // A dry run leaves the stored shapes and their fingerprint as they are, so only recognizing a planned
  // rdfs:subClassOf as a shape change makes it validate in full.
  it('validates a dry run that adds rdfs:subClassOf in full', async () => {
    const [app] = apps;
    expect((await write(app!, [
      triple('S', RDF + 'type', iri(SH + 'NodeShape')),
      triple('S', SH + 'targetClass', node('B')),
      triple('S', SH + 'property', node('P')),
      triple('P', SH + 'path', node('name')),
      triple('P', SH + 'minCount', literal('1', XSD + 'integer')),
    ])).statusCode).toBe(201);
    expect((await write(app!, [triple('x', RDF + 'type', node('D'))])).statusCode).toBe(201);
    const subclass = triple('D', RDFS + 'subClassOf', node('B'));
    const planned = await dryRun(app!, [subclass]);
    expect(planned.statusCode, planned.body).toBe(200);
    expect(planned.json().validation).toMatchObject({ valid: false, errors: [expect.objectContaining({ code: 'MinCountViolation', focusNode: base + 'x' })] });
    expect((await write(app!, [subclass])).statusCode).toBe(400);
  });
});
