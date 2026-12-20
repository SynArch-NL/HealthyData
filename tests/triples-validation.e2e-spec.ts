import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Parser } from 'n3';

import { DatabaseService } from '../src/infrastructure/db/database.service';
import { resetOneDbTestData } from './onedb-test-db';
import { openApiSchemas, undeclaredFields } from './openapi-document.helper';
import { startTestApp } from './test-app.helper';

const XSD = 'http://www.w3.org/2001/XMLSchema#';

describe('Triples API SHACL validation', () => {
  let app!: NestFastifyApplication;
  let databaseService!: DatabaseService;

  beforeAll(async () => {
    // Fails, like every suite that needs PostgreSQL, when it is unreachable.
    ({ app, db: databaseService } = await startTestApp());
  });

  beforeEach(async () => {
    await resetOneDbTestData(databaseService);
    const quads = new Parser().parse(
      '@prefix sh: <http://www.w3.org/ns/shacl#>. @prefix ex: <https://example.org/>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>. <https://example.org/shapes/ObservationShape> a sh:NodeShape;sh:targetClass ex:Observation;sh:property [sh:path ex:hasStatus;sh:nodeKind sh:Literal;sh:datatype xsd:string;sh:in ("draft" "final");sh:minCount 1;sh:maxCount 1].',
    );
    const term = (value: (typeof quads)[number]['object']) =>
      value.termType === 'Literal'
        ? JSON.stringify(value.value) + '^^<' + value.datatype.value + '>'
        : '<' +
          (value.termType === 'BlankNode' ? 'urn:test-shape:' + value.value : value.value) +
          '>';
    const response = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        items: quads.map((q) => ({
          subject: { term: term(q.subject) },
          predicate: { term: term(q.predicate) },
          object: { term: term(q.object) },
        })),
      },
    });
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

  it('returns only fields that the OpenAPI document declares, for the subject graph and the shape triples (#130)', async () => {
    const subject = { term: '<https://example.org/Observation/declared>' };
    const created = await app.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: {
        mode: 'all-or-nothing',
        items: [
          {
            subject,
            predicate: { term: '<http://www.w3.org/1999/02/22-rdf-syntax-ns#type>' },
            object: { term: '<https://example.org/Observation>' },
          },
          {
            subject,
            predicate: { term: '<https://example.org/hasStatus>' },
            object: { term: '"final"' },
          },
          {
            subject,
            predicate: { term: '<https://example.org/source>' },
            object: { term: `"https://example.org/report"^^<${XSD}anyURI>` },
          },
        ],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const subjectValueListId = created.json().items[0].triple.subjectValueListId;

    const response = await app.inject({
      method: 'GET',
      url: `/validation/subjects/${subjectValueListId}/shapes?includeGraph=true`,
    });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    // The typed literal carries its datatype IRI, and the shape triples hold typed literals.
    expect(body.triples.map((triple: { object: object }) => triple.object)).toContainEqual(
      expect.objectContaining({ dataType: 'dtTypedLiteral', datatype: `${XSD}anyURI` }),
    );
    expect(body.shapeTriples.map((triple: { object: object }) => triple.object)).toContainEqual(
      expect.objectContaining({ type: 'literal', value: '1', datatype: `${XSD}integer` }),
    );
    expect(body.shapes).toHaveLength(1);
    expect(
      undeclaredFields(openApiSchemas(app), 'ResolvedShapeCollectionResponseDto', body),
    ).toEqual([]);
  });
});
