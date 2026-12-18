import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { AppModule } from '../../src/app.module';
import { configureHttpApp } from '../../src/app.setup';
import { isPublicRoute, PUBLIC_ROUTES } from '../../src/auth/pre-parsing-authentication';
import { IS_PUBLIC } from '../../src/auth/public.decorator';
import { REQUIRED_SCOPES, ROUTE_CONFIG_SCOPES } from '../../src/auth/require-scopes.decorator';
import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { configureTestAuthEnv } from './test-client.helper';

type Constructor = abstract new (...args: never[]) => unknown;

// The route table of the plan (docs/architecture/authentication-implementation-plan.md, phase 1).
// GET /docs and /docs/openapi.json are public too; Swagger serves them outside Nest's guards.
const EXPECTED: Record<string, string> = {
  'GET /health': 'public',
  'GET /triples': 'triples:read',
  'GET /triples/:tripleId': 'triples:read',
  'GET /triples/subjects/:subjectValueListId': 'triples:read',
  'GET /triples/subjects/:subjectValueListId/predicates/:predicateValueListId': 'triples:read',
  'POST /triples/subjects/search': 'triples:read',
  'POST /triples': 'triples:write',
  'POST /triples/batch': 'triples:write',
  'POST /triples/transaction': 'triples:transaction',
  'GET /validation/capabilities': 'validation:read',
  // With includeGraph=true the handler also requires triples:read (tests/auth.e2e-spec.ts, #125).
  'GET /validation/subjects/:subjectValueListId/shapes': 'validation:read',
  'POST /validation/dataset': 'validation:audit',
  'POST /validation/subjects/:subjectValueListId': 'validation:audit',
  'POST /validation/subjects/:subjectValueListId/resolved': 'validation:audit',
};

// The routes the Swagger module serves outside Nest's controllers and guards (SwaggerModule.setup:
// the UI, its init script under both paths it uses, its assets and the JSON document), all public
// under /docs. A route that a module or configureHttpApp registers outside a controller fails the
// test below until it is listed here or in EXPECTED, and documented; a Swagger update that fails it
// needs its new route checked.
const DOCUMENT_ROUTES = [
  'GET /docs',
  'GET /docs/',
  'GET /docs/*',
  'GET /docs/LICENSE',
  'GET /docs/docs/swagger-ui-init.js',
  'GET /docs/index.html',
  'GET /docs/openapi.json',
  'GET /docs/swagger-ui-init.js',
];

describe('route scopes', () => {
  it('make every route public or name its scope, as in the plan', () => {
    expect(Object.fromEntries(collectControllers(AppModule).flatMap(describeRoutes))).toEqual(
      EXPECTED,
    );
  });

  it('match the public routes of the hook that authenticates before the body is parsed', () => {
    const publicRoutes = collectControllers(AppModule)
      .flatMap(describeRoutes)
      .filter(([, scope]) => scope === 'public')
      .map(([route]) => route.split(' ')[1]);
    expect(publicRoutes).toEqual([...PUBLIC_ROUTES]);
  });

  it('cover every route the modules and configureHttpApp register, those outside a controller included', async () => {
    process.env.DB_HOST = process.env.DB_HOST ?? '127.0.0.1';
    process.env.DB_NAME = process.env.DB_NAME ?? 'onedb';
    process.env.DB_USER = process.env.DB_USER ?? 'onedb';
    configureTestAuthEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DatabaseService)
      .useValue({})
      .compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    const served = new Map<string, string[] | undefined>();
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('onRoute', (route) => {
        for (const method of [route.method].flat()) {
          served.set(
            `${method} ${route.url}`,
            (route.config as Record<string, string[] | undefined> | undefined)?.[
              ROUTE_CONFIG_SCOPES
            ],
          );
        }
      });
    try {
      configureHttpApp(app);
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
    } finally {
      await app.close();
    }

    // Fastify adds a HEAD route to every GET route, answered like the GET; any other HEAD route counts.
    for (const route of [...served.keys()]) {
      if (route.startsWith('HEAD ') && served.has(`GET ${route.slice('HEAD '.length)}`))
        served.delete(route);
    }
    expect([...served.keys()].sort()).toEqual(
      [...Object.keys(EXPECTED), ...DOCUMENT_ROUTES].sort(),
    );
    for (const [route, scopes] of served) {
      if (DOCUMENT_ROUTES.includes(route))
        expect(isPublicRoute(route.split(' ')[1]), route).toBe(true);
      else if (EXPECTED[route] !== 'public')
        expect(scopes?.join(' + '), route).toBe(EXPECTED[route]);
    }
  });
});

function collectControllers(
  moduleClass: Constructor,
  visited = new Set<Constructor>(),
): Constructor[] {
  if (visited.has(moduleClass)) return [];
  visited.add(moduleClass);
  const controllers = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, moduleClass) ??
    []) as Constructor[];
  const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleClass) ??
    []) as Constructor[];
  return [...controllers, ...imports.flatMap((imported) => collectControllers(imported, visited))];
}

function describeRoutes(controller: Constructor): [string, string][] {
  const prefix = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
  return Object.getOwnPropertyNames(controller.prototype)
    .filter((name) => name !== 'constructor')
    .flatMap((name): [string, string][] => {
      const handler = (controller.prototype as Record<string, unknown>)[name] as object;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
      if (path === undefined) return [];
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
      const route = `${method} ${`/${prefix}/${path}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1')}`;
      const isPublic =
        Reflect.getMetadata(IS_PUBLIC, handler) ?? Reflect.getMetadata(IS_PUBLIC, controller);
      const scopes = (Reflect.getMetadata(REQUIRED_SCOPES, handler) ??
        Reflect.getMetadata(REQUIRED_SCOPES, controller)) as string[] | undefined;
      const scope = isPublic ? 'public' : scopes ? scopes.join(' + ') : 'none';
      return [[route, scope]];
    });
}
