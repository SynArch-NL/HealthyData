import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';

import { AppModule } from '../../src/app.module';
import { PUBLIC_ROUTES } from '../../src/auth/pre-parsing-authentication';
import { IS_PUBLIC } from '../../src/auth/public.decorator';
import { ACCEPTS_MUTATION_TOKEN, REQUIRED_SCOPES } from '../../src/auth/require-scopes.decorator';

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
  'POST /triples/transaction': 'triples:transaction (accepts the deprecated mutation token)',
  'GET /validation/capabilities': 'validation:read',
  'GET /validation/subjects/:subjectValueListId/shapes': 'validation:read',
  'POST /validation/dataset': 'validation:audit',
  'POST /validation/subjects/:subjectValueListId': 'validation:audit',
  'POST /validation/subjects/:subjectValueListId/resolved': 'validation:audit',
};

describe('route scopes', () => {
  it('make every route public or name its scope, as in the plan', () => {
    expect(Object.fromEntries(collectControllers(AppModule).flatMap(describeRoutes))).toEqual(EXPECTED);
  });

  it('match the public routes of the hook that authenticates before the body is parsed', () => {
    const publicRoutes = collectControllers(AppModule).flatMap(describeRoutes).filter(([, scope]) => scope === 'public').map(([route]) => route.split(' ')[1]);
    expect(publicRoutes).toEqual([...PUBLIC_ROUTES]);
  });
});

function collectControllers(moduleClass: Constructor, visited = new Set<Constructor>()): Constructor[] {
  if (visited.has(moduleClass)) return [];
  visited.add(moduleClass);
  const controllers = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, moduleClass) ?? []) as Constructor[];
  const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleClass) ?? []) as Constructor[];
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
      const isPublic = Reflect.getMetadata(IS_PUBLIC, handler) ?? Reflect.getMetadata(IS_PUBLIC, controller);
      const scopes = (Reflect.getMetadata(REQUIRED_SCOPES, handler) ?? Reflect.getMetadata(REQUIRED_SCOPES, controller)) as string[] | undefined;
      const token = Reflect.getMetadata(ACCEPTS_MUTATION_TOKEN, handler) === true;
      const scope = isPublic ? 'public' : scopes ? scopes.join(' + ') + (token ? ' (accepts the deprecated mutation token)' : '') : 'none';
      return [[route, scope]];
    });
}
