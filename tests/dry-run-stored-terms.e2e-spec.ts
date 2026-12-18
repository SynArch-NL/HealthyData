import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { toCreateTripleInput } from '../src/api/triples/triples.request-mapper';
import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { TripleService } from '../src/infrastructure/onedb-triples/triple.service';
import { CoreDatasetRepository } from '../src/validation/shacl/core-dataset';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

const EX = 'https://dry-run.e2e/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const iri = (value: string) => ({ term: `<${value}>` });
const triple = (s: string, p: string, object: object) => ({
  subject: iri(s),
  predicate: iri(p),
  object,
});

// #121: a dry run validates the terms that the commit stores and reads back, so the two give the
// same verdict and refuse the same values.
describe('A dry run of POST /triples/transaction', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;
  let triples: TripleService;
  let datasets: CoreDatasetRepository;
  const send = (payload: object) =>
    app.inject({ method: 'POST', url: '/triples/transaction', payload });
  const batch = (items: object[]) =>
    app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: { mode: 'all-or-nothing', items },
    });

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
    const commit = await send({
      deleteTripleIds: [],
      insert,
      dryRun: false,
      expectedStateHash: dryRun.json().expectedStateHash,
    });
    return {
      dryRun: dryRun.json().validation as { valid: boolean; errors: Array<{ code: string }> },
      commit,
    };
  }

  it('gives the verdict of the commit for a decimal written with a trailing zero (the steps of the issue)', async () => {
    expect(
      (
        await batch([
          triple(`${EX}InvoiceShape`, `${RDF}type`, iri(`${SH}NodeShape`)),
          triple(`${EX}InvoiceShape`, `${SH}targetClass`, iri(`${EX}Invoice`)),
          triple(`${EX}InvoiceShape`, `${SH}property`, iri(`${EX}InvoiceShape-amount`)),
          triple(`${EX}InvoiceShape-amount`, `${SH}path`, iri(`${EX}amount`)),
          triple(`${EX}InvoiceShape-amount`, `${SH}pattern`, { term: '"[.][0-9]{2}$"' }),
        ])
      ).statusCode,
    ).toBe(201);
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
    expect(
      (
        await batch([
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
        ])
      ).statusCode,
    ).toBe(201);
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
    const commit = await send({
      deleteTripleIds: [],
      insert,
      dryRun: false,
      expectedStateHash: '0'.repeat(64),
    });
    const single = await app.inject({ method: 'POST', url: '/triples', payload: insert[0]! });
    expect(dryRun.statusCode).toBe(400);
    expect(commit.statusCode).toBe(400);
    expect(dryRun.json().message).toBe(commit.json().message);
    // The same refusal as storing the value on its own.
    expect(single.statusCode).toBe(400);
    expect(single.json().message).toBe(dryRun.json().message);
  });

  it('gives the verdict of the commit for a float that PostgreSQL writes back in another form', async () => {
    expect(
      (
        await batch([
          triple(`${EX}S`, `${SH}targetNode`, iri(`${EX}a`)),
          triple(`${EX}S`, `${SH}property`, iri(`${EX}S-weight`)),
          triple(`${EX}S-weight`, `${SH}path`, iri(`${EX}weight`)),
          triple(`${EX}S-weight`, `${SH}in`, iri(`${EX}list`)),
          triple(`${EX}list`, `${RDF}first`, { term: '"133.20312"^^xsd:float' }),
          triple(`${EX}list`, `${RDF}rest`, iri(`${RDF}nil`)),
        ])
      ).statusCode,
    ).toBe(201);
    // 133.203125 is the same 32-bit float, which PostgreSQL writes as 133.20312.
    const { dryRun, commit } = await dryRunThenCommit([
      triple(`${EX}a`, `${EX}weight`, { term: '"133.203125"^^xsd:float' }),
    ]);
    expect(dryRun).toMatchObject({ valid: true, errors: [] });
    expect(commit.statusCode, commit.body).toBe(200);
  });

  // PostgreSQL would store the IRI with U+FFFD in place of the surrogate, another string than the one
  // validated and hashed; the API refuses it before anything is planned (#176).
  it('refuses a subject IRI with a lone surrogate in the dry run, before a hash is made', async () => {
    const insert = [triple(`${EX}s\uD800`, `${EX}p`, { term: '"a"' })];
    const dryRun = await send({ deleteTripleIds: [], insert, dryRun: true });
    expect(dryRun.statusCode, dryRun.body).toBe(400);
    expect(dryRun.json().message).toContain('subject.term must be well-formed Unicode');
  });

  it('hashes a literal subject as stored, so a dry run that has gone stale answers 409', async () => {
    const insert = [
      {
        subject: { type: 'decimal', value: '1.50' },
        predicate: iri(`${EX}p`),
        object: { term: '"a"' },
      },
    ];
    const dryRun = await send({ deleteTripleIds: [], insert, dryRun: true });
    expect(dryRun.statusCode, dryRun.body).toBe(200);
    // Another write to the subject 1.5, which is the stored form of 1.50.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/triples',
          payload: {
            subject: { type: 'decimal', value: '1.5' },
            predicate: iri(`${EX}q`),
            object: { term: '"b"' },
          },
        })
      ).statusCode,
    ).toBe(201);
    const commit = await send({
      deleteTripleIds: [],
      insert,
      dryRun: false,
      expectedStateHash: dryRun.json().expectedStateHash,
    });
    expect(commit.statusCode).toBe(409);
  });

  // Every supported datatype in the term style, written in a form that storage changes where it can,
  // and floats that PostgreSQL writes back in another form (ties, boundaries, powers of two).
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
    ['xsd:float, rounded', '"0.10000001"^^xsd:float'],
    ['xsd:float, a tie', '"133.203125"^^xsd:float'],
    ['xsd:float, another tie', '"1048576.25"^^xsd:float'],
    ['xsd:float, a boundary', '"191905792"^^xsd:float'],
    ['xsd:float, a power of two', '"1.2621774483536189E-29"^^xsd:float'],
    ['xsd:date', '"2026-04-15"^^xsd:date'],
    ['xsd:time', '"13:45:00.10"^^xsd:time'],
    ['xsd:dateTime', '"2026-04-15T15:45:00.123456+02:00"^^xsd:dateTime'],
    ['xsd:hexBinary', '"ab"^^xsd:hexBinary'],
    ['xsd:string', '"text"'],
    ['rdf:langString', '"tekst"@NL'],
    ['xsd:anyURI', '"https://dry-run.e2e/x"^^xsd:anyURI'],
    ['an IRI', '<https://dry-run.e2e/o>'],
    // The API refuses a lone surrogate (#176); a caller below it, such as a script, still gets the term
    // PostgreSQL stores, U+FFFD in its place. The input is parsed without it and then given it.
    ['a string with a lone surrogate', '"a_b"', 'a\uD800b'],
    ['an IRI with a lone surrogate', '<https://dry-run.e2e/o_>', 'https://dry-run.e2e/o\uD800'],
    [
      'an anyURI with a lone surrogate',
      '"https://dry-run.e2e/x_"^^xsd:anyURI',
      'https://dry-run.e2e/x\uD800',
    ],
  ])(
    'plans for %s the term that is read back after storing it',
    async (_datatype, term, value?: string) => {
      const input = toCreateTripleInput(triple(`${EX}s`, `${EX}p`, { term }) as never);
      if (value !== undefined) input.object.value = value;
      const [planned] = await triples.planInserts([input], db);
      const stored = await triples.createTriple(input);
      const [readBack] = await datasets.readByIds(db, [stored.tripleId]);
      expect({
        subject: planned!.subject,
        predicate: planned!.predicate,
        object: planned!.object,
      }).toEqual({
        subject: readBack!.subject,
        predicate: readBack!.predicate,
        object: readBack!.object,
      });
    },
  );

  // The legacy and structured input styles, a literal subject and predicate included.
  it.each([
    [
      'numeric',
      {
        subject: iri(`${EX}s`),
        predicate: iri(`${EX}p`),
        object: { type: 'numeric', value: '1.50' },
      },
    ],
    [
      'a decimal as a JSON number',
      { subject: iri(`${EX}s`), predicate: iri(`${EX}p`), object: { type: 'decimal', value: 1.5 } },
    ],
    [
      'a float as a JSON number',
      {
        subject: iri(`${EX}s`),
        predicate: iri(`${EX}p`),
        object: { type: 'float', value: 133.203125 },
      },
    ],
    [
      'a structured literal',
      {
        subject: iri(`${EX}s`),
        predicate: iri(`${EX}p`),
        object: { termType: 'literal', value: '1.50', datatype: 'xsd:decimal' },
      },
    ],
    [
      'a literal subject and predicate',
      {
        subject: { type: 'decimal', value: '1.50' },
        predicate: { type: 'time', value: '13:45:00.10' },
        object: { term: '"o"' },
      },
    ],
  ])('plans %s as it is read back after storing it', async (_case, body) => {
    const input = toCreateTripleInput(body as never);
    const [planned] = await triples.planInserts([input], db);
    const stored = await triples.createTriple(input);
    const [readBack] = await datasets.readByIds(db, [stored.tripleId]);
    expect({
      subject: planned!.subject,
      predicate: planned!.predicate,
      object: planned!.object,
    }).toEqual({
      subject: readBack!.subject,
      predicate: readBack!.predicate,
      object: readBack!.object,
    });
  });
});
