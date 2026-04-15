import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

describe('Triples API', () => {
  let app: NestFastifyApplication;
  let databaseService: DatabaseService;
  const createdTripleIds: string[] = [];
  const createdValueListIds: string[] = [];

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();

    const testingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = testingModule.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });

    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    databaseService = testingModule.get(DatabaseService);

    await ensureOneDbTestSchema(databaseService);
    await resetOneDbTestData(databaseService);
  });

  afterEach(async () => {
    createdTripleIds.length = 0;
    createdValueListIds.length = 0;
    await resetOneDbTestData(databaseService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('creates and reads triples through generic /triples endpoints', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Patient/55',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/openEHR/value',
        },
        object: {
          type: 'boolean',
          value: true,
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();
    createdTripleIds.push(createdTriple.tripleId);
    createdValueListIds.push(
      createdTriple.subjectValueListId,
      createdTriple.predicateValueListId,
      createdTriple.objectValueListId,
    );

    const readResponse = await app.inject({
      method: 'GET',
      url: `/triples/${createdTriple.tripleId}`,
    });

    expect(readResponse.statusCode).toBe(200);
    expect(readResponse.json()).toEqual(createdTriple);
  });

  it('accepts Turtle-like RDF terms and stores them via the existing OneDB schema objects', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Patient/term-1>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          term: '2',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();
    createdTripleIds.push(createdTriple.tripleId);
    createdValueListIds.push(
      createdTriple.subjectValueListId,
      createdTriple.predicateValueListId,
      createdTriple.objectValueListId,
    );

    expect(createdTriple.object).toMatchObject({
      dataTypeId: 1,
      dataType: 'dtTinyInt',
      rawValue: 2,
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:integer',
      rdfTerm: '2',
    });
  });

  it('accepts explicit xsd:dateTime literals and normalizes them to UTC through dtDateTime', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Observation/recorded-at>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          term: '"2026-04-15T15:45:00+02:00"^^xsd:dateTime',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();
    createdTripleIds.push(createdTriple.tripleId);
    createdValueListIds.push(
      createdTriple.subjectValueListId,
      createdTriple.predicateValueListId,
      createdTriple.objectValueListId,
    );

    expect(createdTriple.object).toMatchObject({
      dataTypeId: 10,
      dataType: 'dtDateTime',
      rawValue: '2026-04-15T13:45:00.000Z',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:dateTime',
      rdfTerm: '"2026-04-15T13:45:00.000Z"^^xsd:dateTime',
    });
  });

  it('accepts explicit xsd:date literals and stores them through dtDate', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Observation/effective-date>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          term: '"2026-04-15"^^xsd:date',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();
    createdTripleIds.push(createdTriple.tripleId);
    createdValueListIds.push(
      createdTriple.subjectValueListId,
      createdTriple.predicateValueListId,
      createdTriple.objectValueListId,
    );

    expect(createdTriple.object).toMatchObject({
      dataTypeId: 9,
      dataType: 'dtDate',
      rawValue: '2026-04-15',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:date',
      rdfTerm: '"2026-04-15"^^xsd:date',
    });
  });

  it('accepts explicit xsd:hexBinary literals and stores them through dtBinary', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Observation/blob-1>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          term: '"0a0b"^^xsd:hexBinary',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();
    createdTripleIds.push(createdTriple.tripleId);
    createdValueListIds.push(
      createdTriple.subjectValueListId,
      createdTriple.predicateValueListId,
      createdTriple.objectValueListId,
    );

    expect(createdTriple.object).toMatchObject({
      dataTypeId: 18,
      dataType: 'dtBinary',
      rawValue: '0A0B',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:hexBinary',
      rdfTerm: '"0A0B"^^xsd:hexBinary',
    });
  });

  it('registers RDF term semantics as separate metadata triples for each component occurrence', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Patient/meta-1>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          term: '"https://example.org/not-an-iri-resource"^^xsd:anyURI',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();

    expect(createdTriple.subject).toMatchObject({
      rdfTermType: 'iri',
      rdfTerm: '<https://example.org/Patient/meta-1>',
    });
    expect(createdTriple.object).toMatchObject({
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:anyURI',
      rdfTerm: '"https://example.org/not-an-iri-resource"^^xsd:anyURI',
    });

    const metadataTriples = await databaseService.query<{ count: string }>(
      `SELECT COUNT(*)::text AS "count"
       FROM "Triples" t
       INNER JOIN "valueList" sp ON sp."id" = t."predicateId"
       INNER JOIN "dtVarChar" p ON p."id" = sp."valueId" AND sp."dataTypeId" = 13
       WHERE p."value" IN ($1, $2)`,
      [
        'urn:healthydata:onedb:meta:rdf-term-kind',
        'urn:healthydata:onedb:meta:rdf-datatype',
      ],
    );

    expect(metadataTriples.rows[0]?.count).toBe('4');
  });

  it('supports semantically neutral query filters without /specification or /mapping routes', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Observation/77',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/hasStatus',
        },
        object: {
          type: 'string',
          value: 'final',
        },
      },
    });

    const createdTriple = createResponse.json();
    createdTripleIds.push(createdTriple.tripleId);
    createdValueListIds.push(
      createdTriple.subjectValueListId,
      createdTriple.predicateValueListId,
      createdTriple.objectValueListId,
    );

    const response = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
        subjectValue: 'https://example.org/Observation/77',
        predicateType: 'uri',
        predicateValue: 'https://example.org/hasStatus',
        objectType: 'string',
        objectValue: 'final',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [createdTriple],
      limit: 50,
      offset: 0,
    });
  });

  it('rejects incomplete semantic query filters', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      message: 'subjectType and subjectValue must be provided together for semantic filtering',
      path: '/triples?subjectType=uri',
      method: 'GET',
    });
  });

  it('rejects invalid body values for the generic DTO contract', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'not-a-valid-uri',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/hasValue',
        },
        object: {
          type: 'string',
          value: 'ok',
        },
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      path: '/triples',
      method: 'POST',
    });
  });

  it('rejects ambiguous string literals when RDF datatype intent is unclear', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Observation/ambiguous>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          termType: 'literal',
          value: '2',
        },
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      message:
        'object.value looks like an integer literal; use term "2", datatype "xsd:integer", or legacy type "integer" to make it explicit',
      path: '/triples',
      method: 'POST',
    });
  });

  it('rejects date-like string literals when RDF datatype intent is unclear', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          term: '<https://example.org/Observation/ambiguous-date>',
        },
        predicate: {
          term: '<https://example.org/openEHR/value>',
        },
        object: {
          termType: 'literal',
          value: '2026-04-15',
        },
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      message:
        `object.value looks like a date literal; use term '"2026-04-15"^^xsd:date' or datatype "xsd:date" to make it explicit`,
      path: '/triples',
      method: 'POST',
    });
  });

  it('reuses existing RDF-terms and the existing triple on repeated POST /triples', async () => {
    const firstResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Patient/reuse-api',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/openEHR/value',
        },
        object: {
          type: 'boolean',
          value: false,
        },
      },
    });
    const secondResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Patient/reuse-api',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/openEHR/value',
        },
        object: {
          type: 'boolean',
          value: false,
        },
      },
    });

    expect(firstResponse.statusCode).toBe(201);
    expect(secondResponse.statusCode).toBe(201);

    const firstTriple = firstResponse.json();
    const secondTriple = secondResponse.json();

    createdTripleIds.push(firstTriple.tripleId, secondTriple.tripleId);
    createdValueListIds.push(
      firstTriple.subjectValueListId,
      firstTriple.predicateValueListId,
      firstTriple.objectValueListId,
      secondTriple.subjectValueListId,
      secondTriple.predicateValueListId,
      secondTriple.objectValueListId,
    );

    expect(secondTriple).toEqual(firstTriple);
  });
});
