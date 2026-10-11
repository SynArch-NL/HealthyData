import { MODULE_METADATA, PARAMTYPES_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { getMetadataStorage } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { TripleQueryDto } from '../src/api/triples/triples.contracts';
import { AppModule } from '../src/app.module';

type Constructor = abstract new (...args: never[]) => unknown;

interface RouteArgument {
  index: number;
  data?: unknown;
}

// The global ValidationPipe finds a DTO through the design:paramtypes metadata of the route handler.
// Without it (a transform that emits no decorator metadata, or a parameter typed as an interface)
// the pipe sees Object and silently validates nothing.
describe('DTO validation metadata', () => {
  it('resolves every whole @Body() and @Query() parameter to a class-validator DTO', () => {
    const parameters = collectControllers(AppModule).flatMap(describeDtoParameters);
    const unvalidated = parameters.filter((parameter) => !hasValidationRules(parameter.type));

    expect(parameters.length).toBeGreaterThan(0);
    expect(parameters).toContainEqual({
      route: 'TriplesController.findTriples',
      source: 'query',
      type: TripleQueryDto,
    });
    expect(unvalidated.map((parameter) => `${parameter.route} (${parameter.source})`)).toEqual([]);
  });
});

function collectControllers(moduleClass: Constructor, visited = new Set<Constructor>()): Constructor[] {
  if (visited.has(moduleClass)) {
    return [];
  }

  visited.add(moduleClass);

  const controllers = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, moduleClass) ?? []) as Constructor[];
  const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleClass) ?? []) as Constructor[];

  return [...controllers, ...imports.flatMap((imported) => collectControllers(imported, visited))];
}

function describeDtoParameters(
  controller: Constructor,
): { route: string; source: 'body' | 'query'; type: unknown }[] {
  return Object.getOwnPropertyNames(controller.prototype)
    .filter((method) => method !== 'constructor')
    .flatMap((method) => {
      const routeArguments = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, method) ?? {}) as Record<
        string,
        RouteArgument
      >;
      const parameterTypes = (Reflect.getMetadata(PARAMTYPES_METADATA, controller.prototype, method) ?? []) as unknown[];

      return Object.entries(routeArguments).flatMap(([key, argument]) => {
        const paramtype = Number(key.split(':')[0]);
        const source =
          paramtype === RouteParamtypes.BODY ? 'body' : paramtype === RouteParamtypes.QUERY ? 'query' : undefined;

        // A named field such as @Query('limit') is a primitive, which the pipe does not validate as a DTO.
        if (!source || argument.data !== undefined) {
          return [];
        }

        return [{ route: `${controller.name}.${method}`, source, type: parameterTypes[argument.index] }];
      });
    });
}

function hasValidationRules(type: unknown): boolean {
  return (
    typeof type === 'function' &&
    type !== Object &&
    getMetadataStorage().getTargetValidationMetadatas(type, '', false, false).length > 0
  );
}
