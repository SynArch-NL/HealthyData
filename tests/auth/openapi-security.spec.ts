import { BadRequestException, type ArgumentsHost } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { schemaTables } from '../../scripts/check-documents.mjs';
import { AppModule } from '../../src/app.module';
import { configureHttpApp } from '../../src/app.setup';
import type { HttpErrorDetails } from '../../src/common/errors/http-error.util';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { bearer, configureTestAuthEnv } from './test-client.helper';

type Operation = {
  description?: string;
  security?: Record<string, string[]>[];
  parameters?: {
    name: string;
    in: string;
    deprecated?: boolean;
    required?: boolean;
    schema?: { default?: unknown };
  }[];
  responses: Record<string, { content?: Record<string, { schema?: object }> }>;
  'x-required-scopes'?: string[];
};

type Schema = {
  type?: string;
  description?: string;
  maxLength?: number;
  enum?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  oneOf?: Schema[];
  $ref?: string;
};

/**
 * The error statuses of each operation, as HD can answer them (docs/api/api-layer.md, "Error
 * handling"): 400 for every protected route, as an invalid x-on-behalf-of answers it; 404 where a
 * path names a record that must exist; 413 and 415 on every POST, whose body Fastify parses before
 * the handler, also on a route that reads none; 503 wherever the database or the validator is
 * used. A new operation fails the test until it is listed here.
 */
const ERROR_STATUSES: Record<string, string[]> = {
  'GET /health': ['503'],
  'POST /triples': ['400', '401', '403', '413', '415', '503'],
  'GET /triples': ['400', '401', '403', '503'],
  'POST /triples/batch': ['400', '401', '403', '413', '415', '503'],
  'POST /triples/subjects/search': ['400', '401', '403', '413', '415', '503'],
  'GET /triples/{tripleId}': ['400', '401', '403', '404', '503'],
  'GET /triples/subjects/{subjectValueListId}': ['400', '401', '403', '503'],
  'GET /triples/subjects/{subjectValueListId}/predicates/{predicateValueListId}': [
    '400',
    '401',
    '403',
    '503',
  ],
  'POST /triples/transaction': ['400', '401', '403', '409', '413', '415', '503'],
  'GET /validation/capabilities': ['400', '401', '403', '503'],
  'POST /validation/dataset': ['400', '401', '403', '413', '415', '503'],
  'POST /validation/subjects/{subjectValueListId}': [
    '400',
    '401',
    '403',
    '404',
    '413',
    '415',
    '503',
  ],
  'POST /validation/subjects/{subjectValueListId}/resolved': [
    '400',
    '401',
    '403',
    '404',
    '413',
    '415',
    '503',
  ],
  'GET /validation/subjects/{subjectValueListId}/shapes': ['400', '401', '403', '404', '503'],
};

describe('OpenAPI document', () => {
  let app: NestFastifyApplication;
  let document: {
    components: {
      securitySchemes: Record<string, unknown>;
      schemas: Record<string, { properties?: Record<string, Schema>; required?: string[] }>;
    };
    paths: Record<string, Record<string, Operation>>;
  };
  const operations = () =>
    Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item).map(([method, operation]) => ({
        name: `${method.toUpperCase()} ${path}`,
        operation,
      })),
    );

  beforeAll(async () => {
    process.env.DB_HOST = process.env.DB_HOST ?? '127.0.0.1';
    process.env.DB_NAME = process.env.DB_NAME ?? 'onedb';
    process.env.DB_USER = process.env.DB_USER ?? 'onedb';
    configureTestAuthEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] })
      .overrideProvider(DatabaseService)
      .useValue({ ping: async () => ({ status: 'ok', latencyMs: 0 }) })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    // Public, like the UI.
    const response = await app.inject({ method: 'GET', url: '/docs/openapi.json' });
    expect(response.statusCode).toBe(200);
    document = response.json();
  });
  afterAll(async () => {
    await app?.close();
  });

  it('is public, like the UI and /health', async () => {
    expect((await app.inject({ method: 'GET', url: '/docs' })).statusCode).toBeLessThan(400);
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
  });

  it('serves no YAML document: /docs-yaml is not a route', async () => {
    expect(
      (await app.inject({ method: 'GET', url: '/docs-yaml', headers: { authorization: bearer() } }))
        .statusCode,
    ).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/docs-yaml' })).statusCode).toBe(401);
  });

  it('serves the assets of the UI, which @fastify/static serves', async () => {
    const response = await app.inject({ method: 'GET', url: '/docs/swagger-ui.css' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^text\/css/);
  });

  it('gives every operation a schema for its success response', () => {
    const without = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item).flatMap(([method, { responses }]) => {
        const success = Object.entries(responses)
          .filter(([status]) => status.startsWith('2'))
          .map(([, response]) => response as { content?: Record<string, { schema?: object }> });
        // `{ type: 'object' }` alone says nothing.
        const described =
          success.length > 0 &&
          success.every(({ content }) =>
            Object.values(content ?? {}).some(({ schema }) =>
              Object.keys(schema ?? {}).some((key) => key !== 'type'),
            ),
          );
        return described ? [] : [`${method.toUpperCase()} ${path}`];
      }),
    );
    expect(without).toEqual([]);
  });

  it('lists the error statuses of each operation, each with the error payload', () => {
    expect(
      Object.fromEntries(
        operations().map(({ name, operation }) => [
          name,
          Object.keys(operation.responses).filter((status) => !status.startsWith('2')),
        ]),
      ),
    ).toEqual(ERROR_STATUSES);
    for (const { name, operation } of operations()) {
      for (const [status, response] of Object.entries(operation.responses)) {
        if (status.startsWith('2')) continue;
        expect(response.content, `${status} of ${name}`).toEqual({
          'application/json': { schema: { $ref: '#/components/schemas/ErrorResponseDto' } },
        });
      }
    }
  });

  it('declares every field of the error payload, and requires those it always has', () => {
    let payload: Record<string, unknown> = {};
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({
          status: () => ({ send: (body: Record<string, unknown>) => (payload = body) }),
        }),
        getRequest: () => ({ method: 'POST', url: '/triples/batch', routeOptions: {} }),
      }),
    } as unknown as ArgumentsHost;
    // Every detail an exception can carry at once: a report, a reason and the index of an item.
    // Required<>: a detail added to HttpErrorDetails, which resolveErrorDetails reads, fails the
    // typecheck until it is set here.
    const details: Required<HttpErrorDetails> = {
      errors: [],
      appliedShapeIds: [],
      truncated: true,
      code: 'InvalidShapesGraph',
      retryable: false,
      index: 0,
    };
    new AllExceptionsFilter().catch(
      new BadRequestException({ message: 'SHACL validation failed', ...details }),
      host,
    );
    const schema = document.components.schemas.ErrorResponseDto!;
    expect(Object.keys(payload).sort()).toEqual(Object.keys(schema.properties!).sort());
    expect([...schema.required!].sort()).toEqual(
      ['message', 'method', 'path', 'statusCode', 'timestamp'].sort(),
    );
  });

  it('describes every property of the schemas that responses reach: no bare object, no array of arrays (#130)', () => {
    // The schemas the responses refer to, directly and through other schemas.
    const reached = new Set<string>();
    const visit = (node: unknown): void => {
      if (typeof node !== 'object' || node === null) return;
      for (const [key, value] of Object.entries(node)) {
        if (key !== '$ref' || typeof value !== 'string') {
          visit(value);
          continue;
        }
        const name = value.replace('#/components/schemas/', '');
        if (reached.has(name)) continue;
        reached.add(name);
        visit(document.components.schemas[name]);
      }
    };
    for (const { operation } of operations()) visit(operation.responses);
    expect(reached).toContain('ShapeTripleResponseDto');
    // `{ type: 'object' }` alone says nothing of its fields, nor does a list of them, and an array of
    // arrays is no list of strings or objects.
    const bare = (schema: Schema) =>
      schema.type === 'object' && !schema.properties && !schema.oneOf && !schema.$ref;
    expect(
      [...reached].flatMap((name) =>
        Object.entries(document.components.schemas[name]!.properties ?? {})
          .filter(
            ([, schema]) =>
              bare(schema) ||
              (schema.items !== undefined && bare(schema.items)) ||
              schema.items?.type === 'array',
          )
          .map(([property]) => `${name}.${property}`),
      ),
    ).toEqual([]);
  });

  it('refers only to schemas that it declares', () => {
    const references = [
      ...JSON.stringify(document).matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g),
    ].map(([, name]) => name!);
    expect(references).toContain('ValidationErrorDto');
    expect(references.filter((name) => !(name in document.components.schemas))).toEqual([]);
  });

  it('names every typed value table of the schema file as a dataType', () => {
    expect(
      [...document.components.schemas.TripleValueResponseDto!.properties!.dataType!.enum!].sort(),
    ).toEqual(
      schemaTables()
        .filter((table) => /^dt[A-Z]/.test(table))
        .sort(),
    );
  });

  it('gives includeMetadata one default, true, on every route that reads triples (#130)', () => {
    const defaults = operations().flatMap(({ name, operation }) =>
      (operation.parameters ?? [])
        .filter((parameter) => parameter.name === 'includeMetadata')
        .map((parameter) => [name, parameter.schema?.default]),
    );
    expect(Object.fromEntries(defaults)).toEqual({
      'GET /triples': true,
      'GET /triples/subjects/{subjectValueListId}': true,
      'GET /triples/subjects/{subjectValueListId}/predicates/{predicateValueListId}': true,
    });
    expect(
      document.components.schemas.SubjectGraphSearchDto!.properties!.includeMetadata,
    ).toMatchObject({ type: 'boolean', default: true });
  });

  it('declares the datatype IRI of a typed literal value, as its language tag (#130)', () => {
    const value = document.components.schemas.TripleValueResponseDto!;
    expect(value.properties!.datatype).toMatchObject({ type: 'string' });
    expect(value.properties!.language).toMatchObject({ type: 'string' });
    expect(value.required).not.toContain('datatype');
  });

  it('declares the maximum length of the IRIs of a JSON shape, in UTF-16 code units (#249)', () => {
    const { ShapeDefinitionDto: shape, ShapePropertyDefinitionDto: property } =
      document.components.schemas;
    const fields = {
      'ShapeDefinitionDto.id': shape!.properties!.id!,
      'ShapeDefinitionDto.targetClass': shape!.properties!.targetClass!,
      'ShapePropertyDefinitionDto.path': property!.properties!.path!,
      'ShapePropertyDefinitionDto.class': property!.properties!.class!,
    };
    for (const [name, field] of Object.entries(fields)) {
      expect(field.maxLength, name).toBe(2048);
      expect(field.description, name).toContain('at most 2,048 UTF-16 code units');
    }
  });

  it('declares the bearer scheme and requires it on every operation except /health', () => {
    expect(document.components.securitySchemes.bearer).toMatchObject({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: '<clientId>.<secret>',
    });
    expect(document.paths['/health']!.get!.security).toBeUndefined();

    const operations = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item).map(([method, operation]) => ({ path, method, operation })),
    );
    const protectedOperations = operations.filter(({ path }) => path !== '/health');
    expect(protectedOperations.length).toBe(13);
    for (const { path, method, operation } of protectedOperations) {
      expect(operation.security, `${method} ${path}`).toEqual([{ bearer: [] }]);
      expect(Object.keys(operation.responses), `${method} ${path}`).toEqual(
        expect.arrayContaining(['401', '403']),
      );
      // The 401/403 of @RequireScopes replace Nest's implicit success response, so every operation
      // must declare its own.
      expect(
        Object.keys(operation.responses).some((status) => status.startsWith('2')),
        `${method} ${path} has a success response`,
      ).toBe(true);
      expect(
        operation.parameters?.find((parameter) => parameter.name === 'x-on-behalf-of'),
        `${method} ${path}`,
      ).toMatchObject({ in: 'header', required: false });
    }
  });

  it('names the scope of each operation in its description', () => {
    const read = document.paths['/triples']!.get!;
    expect(read['x-required-scopes']).toEqual(['triples:read']);
    expect(read.description).toMatch(/Required scope: `triples:read`\.$/);
    expect(document.paths['/triples']!.post!.description).toMatch(
      /Required scope: `triples:write`\. Inserting SHACL shape triples also requires `shapes:write`\.$/,
    );
    expect(document.paths['/validation/dataset']!.post!.description).toMatch(
      /Required scope: `validation:audit`\.$/,
    );
  });

  it('documents the transaction without the removed x-triple-mutation-token header', () => {
    const transaction = document.paths['/triples/transaction']!.post!;
    expect(transaction.description).toBe(
      'Required scope: `triples:transaction`. Inserting or deleting SHACL shape triples also requires `shapes:write`, for a dry run too.',
    );
    expect(transaction.parameters?.map((parameter) => parameter.name)).toEqual(['x-on-behalf-of']);
    expect(JSON.stringify(document)).not.toContain('x-triple-mutation-token');
  });
});
