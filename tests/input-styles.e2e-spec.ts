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

const EX = 'https://input-styles.test/';
const triple = (object: object) => ({
  subject: { term: `<${EX}s>` },
  predicate: { term: `<${EX}value>` },
  object,
});

// #140: every input style of a value parses with the one parse of its datatype, through HTTP as in
// tests/input-styles.spec.ts. A handful of cases of the owner's decisions, with the stored term.
describe('The input styles of a value through POST /triples', () => {
  let app: NestFastifyApplication;
  let db: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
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
  });

  const post = (object: object) =>
    app.inject({ method: 'POST', url: '/triples', payload: triple(object) });

  it.each<[string, object, string, string]>([
    // Decision 1: a literal without a datatype is an xsd:string, whatever it looks like.
    [
      'a structured "2026-04-15"',
      { termType: 'literal', value: '2026-04-15' },
      'dtString',
      '"2026-04-15"',
    ],
    ['a structured "true"', { termType: 'literal', value: 'true' }, 'dtString', '"true"'],
    ['a structured "urn:a"', { termType: 'literal', value: 'urn:a' }, 'dtString', '"urn:a"'],
    ['a JSON true', { termType: 'literal', value: true }, 'dtBoolean', 'true'],
    // Decision 2: booleans follow XSD in every style, stored as true or false.
    ['a legacy boolean "1"', { type: 'boolean', value: '1' }, 'dtBoolean', 'true'],
    ['a term boolean "0"', { term: '"0"^^xsd:boolean' }, 'dtBoolean', 'false'],
    [
      'a structured boolean "1"',
      { termType: 'literal', value: '1', datatype: 'xsd:boolean' },
      'dtBoolean',
      'true',
    ],
    // Decision 3: numbers follow their XSD lexical forms.
    ['a term decimal "1."', { term: '"1."^^xsd:decimal' }, 'dtDecimal', '"1"^^xsd:decimal'],
    ['a legacy double "1e3"', { type: 'double', value: '1e3' }, 'dtDouble', '"1000"^^xsd:double'],
  ])('stores %s', async (_case, object, dataType, rdfTerm) => {
    const response = await post(object);
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().object).toMatchObject({ dataType, rdfTerm });
  });

  it.each<[string, object, string]>([
    [
      'a legacy boolean "TRUE"',
      { type: 'boolean', value: 'TRUE' },
      'object must be a valid xsd:boolean lexical form',
    ],
    [
      'a term boolean "True"',
      { term: '"True"^^xsd:boolean' },
      'object.value must be a valid xsd:boolean lexical form',
    ],
    [
      'a legacy double "0x1F"',
      { type: 'double', value: '0x1F' },
      'object must be a finite double lexical form',
    ],
    [
      'a term float "0x1F"',
      { term: '"0x1F"^^xsd:float' },
      'object.value must be a finite float lexical form',
    ],
    [
      'a structured double "0x1F"',
      { termType: 'literal', value: '0x1F', datatype: 'xsd:double' },
      'object.value must be a finite double lexical form',
    ],
    [
      'a legacy decimal JSON number 0.0000001',
      { type: 'decimal', value: 0.0000001 },
      'object must be a JSON number that JavaScript writes without an exponent, not 1e-7',
    ],
    ['a JSON number 1.5 without a datatype', { termType: 'literal', value: 1.5 }, 'object.value'],
  ])('refuses %s with 400, and stores nothing', async (_case, object, message) => {
    const response = await post(object);
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json().message).toContain(message);
    expect((await app.inject({ method: 'GET', url: '/triples' })).json().items).toEqual([]);
  });

  // GET /triples parses its filter as the legacy style of a body parses its value.
  it('finds a stored boolean with the filter objectValue in each XSD form, and refuses TRUE', async () => {
    expect((await post({ term: 'true' })).statusCode).toBe(201);
    for (const objectValue of ['true', '1']) {
      const found = await app.inject({
        method: 'GET',
        url: '/triples',
        query: { objectType: 'boolean', objectValue },
      });
      expect(found.statusCode, found.body).toBe(200);
      expect(found.json().items, objectValue).toHaveLength(1);
    }
    const refused = await app.inject({
      method: 'GET',
      url: '/triples',
      query: { objectType: 'boolean', objectValue: 'TRUE' },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().message).toBe(
      'objectValue must be a valid xsd:boolean lexical form: true, false, 1 or 0',
    );
  });
});
