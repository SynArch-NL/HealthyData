import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { toCreateTripleInput } from '../src/api/triples/triples.request-mapper';
import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { plannedTriple, TripleService } from '../src/infrastructure/onedb-triples/triple.service';
import { CoreDatasetRepository } from '../src/validation/shacl/core-dataset';
import { authenticateAsTestClient } from './auth/test-client.helper';
import { configureOneDbTestEnv, ensureOneDbTestDatabase, ensureOneDbTestSchema, resetOneDbTestData } from './onedb-test-db';

const EX = 'https://dry-run.e2e/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const iri = (value: string) => ({ term: `<${value}>` });
const triple = (s: string, p: string, object: object) => ({ subject: iri(s), predicate: iri(p), object });

// #121: a dry run validates the terms that the commit stores and reads back, so the two give the
// same verdict and refuse the same values.
describe('A dry run of POST /triples/transaction', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let triples: TripleService;
  let datasets: CoreDatasetRepository;
  const send = (payload: object) => app.inject({ method: 'POST', url: '/triples/transaction', payload });
  const batch = (items: object[]) => app.inject({ method: 'POST', url: '/triples/batch', payload: { mode: 'all-or-nothing', items } });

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
    triples = module.get(TripleService);
    datasets = module.get(CoreDatasetRepository);
    await ensureOneDbTestSchema(db);
  });
  beforeEach(async () => {
    await resetOneDbTestData(db);
  });
  afterAll(async () => {
    await app?.close();
  });

  async function dryRunThenCommit(insert: object[]) {
    const dryRun = await send({ deleteTripleIds: [], insert, dryRun: true });
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    const commit = await send({ deleteTripleIds: [], insert, dryRun: false, expectedStateHash: dryRun.json().expectedStateHash });
    return { dryRun: dryRun.json().validation as { valid: boolean; errors: Array<{ code: string }> }, commit };
  }

  it('gives the verdict of the commit for a decimal written with a trailing zero (the steps of the issue)', async () => {
    expect((await batch([
      triple(`${EX}InvoiceShape`, `${RDF}type`, iri(`${SH}NodeShape`)),
      triple(`${EX}InvoiceShape`, `${SH}targetClass`, iri(`${EX}Invoice`)),
      triple(`${EX}InvoiceShape`, `${SH}property`, iri(`${EX}InvoiceShape-amount`)),
      triple(`${EX}InvoiceShape-amount`, `${SH}path`, iri(`${EX}amount`)),
      triple(`${EX}InvoiceShape-amount`, `${SH}pattern`, { term: '"[.][0-9]{2}$"' }),
    ])).statusCode).toBe(201);
    const { dryRun, commit } = await dryRunThenCommit([
      triple(`${EX}inv1`, `${RDF}type`, iri(`${EX}Invoice`)),
      triple(`${EX}inv1`, `${EX}amount`, { term: '"1.50"^^xsd:decimal' }),
    ]);
    // Stored as 1.5, which the pattern refuses: in the dry run as in the commit.
    expect(dryRun.valid).toBe(false);
    expect(dryRun.errors.map((error) => error.code)).toContain('PatternViolation');
    expect(commit.statusCode).toBe(400);
    expect(commit.body).toContain('PatternViolation');
  });

  it('gives the verdict of the commit for a time and a count of one stored value', async () => {
    expect((await batch([
      triple(`${EX}S`, `${SH}targetNode`, iri(`${EX}a`)),
      triple(`${EX}S`, `${SH}property`, iri(`${EX}S-at`)),
      triple(`${EX}S-at`, `${SH}path`, iri(`${EX}at`)),
      triple(`${EX}S-at`, `${SH}in`, iri(`${EX}list`)),
      triple(`${EX}list`, `${RDF}first`, { term: '"13:45:00.1"^^xsd:time' }),
      triple(`${EX}list`, `${RDF}rest`, iri(`${RDF}nil`)),
      triple(`${EX}S`, `${SH}property`, iri(`${EX}S-amount`)),
      triple(`${EX}S-amount`, `${SH}path`, iri(`${EX}amount`)),
      triple(`${EX}S-amount`, `${SH}maxCount`, { term: '1' }),
      triple(`${EX}a`, `${EX}amount`, { term: '"1.5"^^xsd:decimal' }),
    ])).statusCode).toBe(201);
    // "13:45:00.10" is the listed time, and "1.50" the stored amount: one value each.
    const { dryRun, commit } = await dryRunThenCommit([
      triple(`${EX}a`, `${EX}at`, { term: '"13:45:00.10"^^xsd:time' }),
      triple(`${EX}a`, `${EX}amount`, { term: '"1.50"^^xsd:decimal' }),
    ]);
    expect(dryRun).toMatchObject({ valid: true, errors: [] });
    expect(commit.statusCode, commit.body).toBe(200);
  });

  it('refuses a value that the commit refuses, with the same status and message', async () => {
    const insert = [triple(`${EX}a`, `${EX}amount`, { type: 'decimal', value: 1e-7 })];
    const dryRun = await send({ deleteTripleIds: [], insert, dryRun: true });
    const commit = await send({ deleteTripleIds: [], insert, dryRun: false, expectedStateHash: '0'.repeat(64) });
    expect(dryRun.statusCode).toBe(400);
    expect(dryRun.json().message).toBe(commit.json().message);
  });

  // Every supported datatype, written in a form that storage changes where it can.
  it.each([
    ['xsd:boolean', '"1"^^xsd:boolean'],
    ['xsd:short', '"007"^^xsd:short'],
    ['xsd:int', '"+7"^^xsd:int'],
    ['xsd:long', '"007"^^xsd:long'],
    ['xsd:integer', '"007"^^xsd:integer'],
    ['xsd:decimal', '"1.50"^^xsd:decimal'],
    ['xsd:double', '"0.1"^^xsd:double'],
    ['xsd:float', '"0.1"^^xsd:float'],
    ['xsd:float, large', '"3.4028235E38"^^xsd:float'],
    ['xsd:date', '"2026-04-15"^^xsd:date'],
    ['xsd:time', '"13:45:00.10"^^xsd:time'],
    ['xsd:dateTime', '"2026-04-15T15:45:00.123456+02:00"^^xsd:dateTime'],
    ['xsd:hexBinary', '"ab"^^xsd:hexBinary'],
    ['xsd:string', '"text"'],
    ['rdf:langString', '"tekst"@NL'],
    ['xsd:anyURI', '"https://dry-run.e2e/x"^^xsd:anyURI'],
    ['an IRI', '<https://dry-run.e2e/o>'],
  ])('plans for %s the term that is read back after storing it', async (_datatype, term) => {
    const input = toCreateTripleInput(triple(`${EX}s`, `${EX}p`, { term }) as never);
    const planned = plannedTriple(input, 'pending-0');
    const stored = await triples.createTriple(input);
    const [readBack] = await datasets.readByIds(db, [stored.tripleId]);
    expect({ subject: planned.subject, predicate: planned.predicate, object: planned.object }).toEqual({ subject: readBack!.subject, predicate: readBack!.predicate, object: readBack!.object });
  });
});
