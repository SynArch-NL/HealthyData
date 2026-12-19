import {
  MODULE_METADATA,
  PARAMTYPES_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { getMetadataStorage } from 'class-validator';

// The global ValidationPipe finds a DTO through the design:paramtypes metadata of the route handler.
// Without it (a compiler or transform that emits no decorator metadata, or a parameter typed as an
// interface) the pipe sees Object and silently validates nothing. tests/dto-validation-metadata.spec.ts
// checks the app as the tests compile it (SWC), scripts/check-build-metadata.ts as tsc builds it.

type Constructor = abstract new (...args: never[]) => unknown;

interface RouteArgument {
  index: number;
  data?: unknown;
}

export interface DtoParameter {
  route: string;
  source: 'body' | 'query';
  type: unknown;
}

/**
 * Every whole `@Body()` and `@Query()` parameter of the controllers of a module and its imports. It
 * follows module classes, dynamic modules and a controller's own methods, as HD's modules and
 * controllers are written: a `forwardRef` import or a handler inherited from a base controller is
 * not seen.
 */
export function dtoParameters(module: ModuleReference): DtoParameter[] {
  return collectControllers(module).flatMap(describeDtoParameters);
}

/** Whether the pipe validates a parameter of this type: a class with class-validator rules. */
export function hasValidationRules(type: unknown): boolean {
  return (
    typeof type === 'function' &&
    type !== Object &&
    getMetadataStorage().getTargetValidationMetadatas(type, '', false, false).length > 0
  );
}

/** A module class, or a dynamic module such as `AppModule.forRoot()`. */
export type ModuleReference =
  Constructor | { module: Constructor; imports?: unknown[]; controllers?: Constructor[] };

/**
 * The controllers of a module and of the modules it imports: a module class's own metadata, and the
 * controllers and imports of a dynamic module besides. A `forwardRef` or a promised import is not
 * followed.
 */
export function collectControllers(
  reference: ModuleReference,
  visited = new Set<Constructor>(),
): Constructor[] {
  const moduleClass = typeof reference === 'function' ? reference : reference.module;
  const dynamicImports = typeof reference === 'function' ? [] : (reference.imports ?? []);
  const dynamicControllers = typeof reference === 'function' ? [] : (reference.controllers ?? []);
  if (visited.has(moduleClass)) {
    return [];
  }

  visited.add(moduleClass);

  const controllers = [
    ...((Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, moduleClass) ?? []) as Constructor[]),
    ...dynamicControllers,
  ];
  const imports = [
    ...((Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleClass) ?? []) as unknown[]),
    ...dynamicImports,
  ].filter(isModuleReference);

  return [...controllers, ...imports.flatMap((imported) => collectControllers(imported, visited))];
}

const isModuleReference = (value: unknown): value is ModuleReference =>
  typeof value === 'function' ||
  (typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'module') === 'function');

function describeDtoParameters(controller: Constructor): DtoParameter[] {
  return Object.getOwnPropertyNames(controller.prototype)
    .filter((method) => method !== 'constructor')
    .flatMap((method) => {
      const routeArguments = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, method) ??
        {}) as Record<string, RouteArgument>;
      const parameterTypes = (Reflect.getMetadata(
        PARAMTYPES_METADATA,
        controller.prototype,
        method,
      ) ?? []) as unknown[];

      return Object.entries(routeArguments).flatMap(([key, argument]): DtoParameter[] => {
        const paramtype = Number(key.split(':')[0]);
        const source =
          paramtype === RouteParamtypes.BODY
            ? 'body'
            : paramtype === RouteParamtypes.QUERY
              ? 'query'
              : undefined;

        // A named field is not checked: in HD's routes each is a string, such as @Param('tripleId'),
        // which the pipe does not validate as a DTO.
        if (!source || argument.data !== undefined) {
          return [];
        }

        return [
          { route: `${controller.name}.${method}`, source, type: parameterTypes[argument.index] },
        ];
      });
    });
}
