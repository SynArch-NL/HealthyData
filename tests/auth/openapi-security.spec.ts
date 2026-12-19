import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { schemaTables } from '../../scripts/check-documents.mjs';
import { AppModule } from '../../src/app.module';
import { configureHttpApp } from '../../src/app.setup';
import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { expectOnly } from '../known-violations.helper';
import { bearer, configureTestAuthEnv } from './test-client.helper';

type Operation = {
  description?: string;
  security?: Record<string, string[]>[];
  parameters?: { name: string; in: string; deprecated?: boolean; required?: boolean }[];
  responses: Record<string, unknown>;
  'x-required-scopes'?: string[];
};

describe('OpenAPI document', () => {
  let app: NestFastifyApplication;
  let document: {
    components: {
      securitySchemes: Record<string, unknown>;
      schemas: Record<string, { properties?: Record<string, { enum?: string[] }> }>;
    };
    paths: Record<string, Record<string, Operation>>;
  };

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
    expectOnly(without, {
      known: {
        '#130': ['GET /health', 'POST /triples/transaction', 'GET /validation/capabilities'],
      },
    });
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
