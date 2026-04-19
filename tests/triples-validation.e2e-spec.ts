import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { SHAPE_DEFINITION_PROVIDER } from '../src/validation/shacl/shape-definition.provider';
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

  beforeAll(async (context) => {
    configureOneDbTestEnv();
    const readiness = await ensureOneDbTestDatabaseReadiness();

    if (!readiness.available) {
      ((context as unknown) as { skip: (note?: string) => void }).skip(readiness.reason);
      return;
    }

    const testingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(SHAPE_DEFINITION_PROVIDER)
      .useValue({
        getShapeDefinitions: async () => [
          {
            id: 'ObservationShape',
            targetClass: 'https://example.org/Observation',
            source: 'code',
            description: 'Pragmatische SHACL MVP-shape voor testvalidatie',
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
      })
      .compile();

    app = testingModule.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });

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
      appliedShapeIds: ['ObservationShape'],
      errors: [
        {
          code: 'MinCountViolation',
          shapeId: 'ObservationShape',
          path: 'https://example.org/hasStatus',
          message:
            'Property https://example.org/hasStatus requires at least 1 value(s), but found 0',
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
    expect(response.json()).toEqual({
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
          id: 'ObservationShape',
          targetClass: 'https://example.org/Observation',
          source: 'code',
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
    expect(validationResponse.json()).toEqual({
      valid: true,
      appliedShapeIds: ['ObservationShape'],
      errors: [],
    });
  });
});
