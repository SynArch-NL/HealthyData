import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Parser } from 'n3';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabaseReadiness,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

describe('Triples API SHACL validation', () => {
  let app!: NestFastifyApplication;
  let databaseService!: DatabaseService;
  let oneDbSuiteReady = false;

  // Vitest 4 offers no skip in beforeAll, so each test skips itself when PostgreSQL is unreachable.

  let unavailable: string | undefined;

  beforeEach(({ skip }) => {

    if (unavailable) skip(unavailable);

  });


  beforeAll(async () => {
    configureOneDbTestEnv();
    const readiness = await ensureOneDbTestDatabaseReadiness();

    if (!readiness.available) {
      unavailable = readiness.reason;
      return;
    }

    const testingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .compile();

    app = testingModule.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });
    authenticateAsTestClient(app);

    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    databaseService = testingModule.get(DatabaseService);
    await ensureOneDbTestSchema(databaseService);
    await resetOneDbTestData(databaseService);
    oneDbSuiteReady = true;
  });

  afterEach(async () => {
    if (!oneDbSuiteReady || !databaseService) {
      return;
    }

    await resetOneDbTestData(databaseService);
  });

  beforeEach(async () => {
    const quads = new Parser().parse('@prefix sh: <http://www.w3.org/ns/shacl#>. @prefix ex: <https://example.org/>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. <https://example.org/shapes/ObservationShape> a sh:NodeShape;sh:targetClass ex:Observation;sh:property [sh:path ex:hasStatus;sh:nodeKind sh:Literal;sh:datatype xsd:string;sh:in ("draft" "final");sh:minCount 1;sh:maxCount 1].');
    const term = (value: (typeof quads)[number]['object']) => value.termType === 'Literal' ? JSON.stringify(value.value)+'^^<'+value.datatype.value+'>' : '<'+(value.termType === 'BlankNode' ? 'urn:test-shape:'+value.value : value.value)+'>';
    const response = await app.inject({method:'POST',url:'/triples/batch',payload:{mode:'all-or-nothing',items:quads.map(q => ({subject:{term:term(q.subject)},predicate:{term:term(q.predicate)},object:{term:term(q.object)}}))}});
    expect(response.statusCode).toBe(201);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('validates all-or-nothing batches against the final subject graph', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        items: [
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/batch-shaped',
            },
            predicate: {
              type: 'uri',
              value: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
            },
            object: {
              type: 'uri',
              value: 'https://example.org/Observation',
            },
          },
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/batch-shaped',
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
        ],
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      mode: 'all-or-nothing',
      total: 2,
      succeeded: 2,
      failed: 0,
    });
  });

  it('returns structured SHACL validation errors when a relevant shape is violated', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Observation/invalid-shaped',
        },
        predicate: {
          type: 'uri',
          value: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
        },
        object: {
          type: 'uri',
          value: 'https://example.org/Observation',
        },
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      message: 'SHACL validation failed',
      method: 'POST',
      path: '/triples',
      appliedShapeIds: ['https://example.org/shapes/ObservationShape'],
      errors: [
        {
          code: 'MinCountViolation',
          shapeId: expect.any(String),
          path: 'https://example.org/hasStatus',
          constraintComponent: 'http://www.w3.org/ns/shacl#MinCountConstraintComponent',
        },
      ],
    });
  });

  it('validates an existing subject against an explicit shape through the validation API', async () => {
    const createSubjectTypeResponse = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        items: [
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/validation-explicit',
            },
            predicate: {
              type: 'uri',
              value: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
            },
            object: {
              type: 'uri',
              value: 'https://example.org/Observation',
            },
          },
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/validation-explicit',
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
        ],
      },
    });

    expect(createSubjectTypeResponse.statusCode).toBe(201);
    const batch = createSubjectTypeResponse.json();
    const subjectValueListId = batch.items[0]?.triple?.subjectValueListId;

    const response = await app.inject({
      method: 'POST',
      url: `/validation/subjects/${subjectValueListId}`,
      payload: {
        shape: {
          id: 'https://example.org/shapes/ObservationShape',
          targetClass: 'https://example.org/Observation',
          properties: [
            {
              path: 'https://example.org/hasStatus',
              nodeKind: 'sh:Literal',
              datatype: 'xsd:string',
              in: [
                {
                  term: '"draft"^^xsd:string',
                },
                {
                  term: '"final"^^xsd:string',
                },
              ],
              minCount: 1,
              maxCount: 1,
            },
          ],
        },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      valid: true,
      appliedShapeIds: ['https://example.org/shapes/ObservationShape'],
      errors: [],
    });
  });

  it('resolves configured shapes for a subject and can expose the current subject graph', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        items: [
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/resolved-shapes',
            },
            predicate: {
              type: 'uri',
              value: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type',
            },
            object: {
              type: 'uri',
              value: 'https://example.org/Observation',
            },
          },
          {
            subject: {
              type: 'uri',
              value: 'https://example.org/Observation/resolved-shapes',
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
        ],
      },
    });

    expect(createResponse.statusCode).toBe(201);
    const batch = createResponse.json();
    const subjectValueListId = batch.items[0]?.triple?.subjectValueListId;

    const resolvedShapesResponse = await app.inject({
      method: 'GET',
      url: `/validation/subjects/${subjectValueListId}/shapes?includeGraph=true`,
    });

    expect(resolvedShapesResponse.statusCode).toBe(200);
    expect(resolvedShapesResponse.json()).toMatchObject({
      shapes: [
        {
          id: 'https://example.org/shapes/ObservationShape',
          targetClass: 'https://example.org/Observation',
          source: 'triples',
          properties: [
            {
              path: 'https://example.org/hasStatus',
              nodeKind: 'sh:Literal',
              datatype: 'xsd:string',
              in: [
                {
                  rdfTermType: 'literal',
                  rawValue: 'draft',
                  rdfDatatype: 'xsd:string',
                },
                {
                  rdfTermType: 'literal',
                  rawValue: 'final',
                  rdfDatatype: 'xsd:string',
                },
              ],
              minCount: 1,
              maxCount: 1,
            },
          ],
        },
      ],
      subject: {
        valueListId: subjectValueListId,
      },
    });
    expect(resolvedShapesResponse.json().triples).toHaveLength(2);

    const validationResponse = await app.inject({
      method: 'POST',
      url: `/validation/subjects/${subjectValueListId}/resolved`,
    });

    expect(validationResponse.statusCode).toBe(200);
    expect(validationResponse.json()).toMatchObject({
      valid: true,
      appliedShapeIds: expect.arrayContaining(['https://example.org/shapes/ObservationShape']),
      errors: [],
    });
  });
});
