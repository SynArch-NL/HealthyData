import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { MetadataScanner } from '@nestjs/core';
import { defaultMetadataStorage } from 'class-transformer/cjs/storage';
import { getMetadataStorage } from 'class-validator';
import { describe, expect, it } from 'vitest';

import {
  collectControllers,
  dtoParameters,
  hasValidationRules,
} from '../scripts/dto-validation-metadata';
import { DatabaseIdPipe } from '../src/api/database-id.pipe';
import { HealthController } from '../src/api/health/health.controller';
import { TripleQueryDto } from '../src/api/triples/triples.contracts';
import { TriplesController } from '../src/api/triples/triples.controller';
import { AppModule } from '../src/app.module';
import { expectOnly } from './known-violations.helper';

// The global ValidationPipe finds a DTO through the design:paramtypes metadata of the route handler.
// Without it (a transform that emits no decorator metadata, or a parameter typed as an interface)
// the pipe sees Object and silently validates nothing. This checks the app as the tests compile it;
// `npm run check:build` checks the tsc build the same way (scripts/check-build-metadata.ts).
describe('DTO validation metadata', () => {
  it('resolves every whole @Body() and @Query() parameter to a class-validator DTO', () => {
    const parameters = dtoParameters(AppModule.forRoot());
    const unvalidated = parameters.filter((parameter) => !hasValidationRules(parameter.type));

    expect(parameters.length).toBeGreaterThan(0);
    expect(parameters).toContainEqual({
      route: 'TriplesController.findTriples',
      source: 'query',
      type: TripleQueryDto,
    });
    expect(unvalidated.map((parameter) => `${parameter.route} (${parameter.source})`)).toEqual([]);
  });

  it('finds the controllers of a dynamic module and of its imports', () => {
    class Inner {}
    Reflect.defineMetadata('controllers', [TriplesController], Inner);
    class Outer {}
    const found = collectControllers({
      module: Outer,
      controllers: [HealthController],
      imports: [Inner],
    });
    expect(found).toEqual([HealthController, TriplesController]);
  });

  it('resolves them the same under the runner of npm run dev (@swc-node/register)', () => {
    // npm run dev runs the sources through this register hook, which the tests do not use; the
    // Docker stack runs the build since ADR 0010. The check of the build, run from the sources
    // under the hook, shows that it emits the metadata too; under tsx the same check fails.
    const result = spawnSync(
      process.execPath,
      ['-r', '@swc-node/register', join('scripts', 'check-build-metadata.ts')],
      { cwd: process.cwd(), encoding: 'utf8', timeout: 60_000 },
    );

    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(/^Decorator metadata: \d+ @Body\(\) and @Query\(\) parameters/);
    expect(result.status).toBe(0);
  });

  it('marks every nested DTO field as required (@IsDefined) or optional, and as an object, so a missing or wrong one answers 400', () => {
    // @ValidateNested alone lets an absent field through to the mapper, where it is a TypeError (500),
    // and validates the elements of an array given where one object belongs.
    const unmarked = requestFields()
      .filter((field) => field.rules.has('nestedValidation'))
      .flatMap(({ name, rules, nested }) => [
        ...(rules.has('isDefined') || rules.has('conditionalValidation') ? [] : [name]),
        ...(rules.has('isObject') ? [] : [`${name} (no @IsObject)`]),
        ...(nested ? [] : [`${name} (no @Type)`]),
      ]);

    expect(unmarked).toEqual([]);
    expect(
      requestFields()
        .filter(({ rules, nested }) => nested && !rules.has('nestedValidation'))
        .map(({ name }) => name),
    ).toEqual([]);
  });

  it('gives every array of a request a maximum length', () => {
    const arrays = requestFields().filter((field) => field.isArray);
    expect(
      arrays
        .filter(({ rules }) => !rules.has('isArray'))
        .map(({ name }) => `${name} (no @IsArray)`),
    ).toEqual([]);
    expectOnly(
      arrays.filter(({ rules }) => !rules.has('arrayMaxSize')).map(({ name }) => name),
      {
        accepted: {
          'CreateTripleBatchDto.items':
            'the limits are settings, TRIPLE_BATCH_MAX_ITEMS and TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS, which the batch checks',
          'TripleTransactionDto.deleteTripleIds':
            'the limit is a setting, TRIPLE_TRANSACTION_MAX_DELETES, which the transaction checks',
          'TripleTransactionDto.insert':
            'the limit is a setting, TRIPLE_TRANSACTION_MAX_INSERTS, which the transaction checks',
          'ShapeDefinitionDto.properties':
            'the limit is a setting, VALIDATION_SHAPE_MAX_PROPERTIES, which the shape mapper checks',
          'ShapePropertyDefinitionDto.in':
            'the limit is a setting over all properties, VALIDATION_SHAPE_MAX_IN_VALUES, which the shape mapper checks',
          'SubjectGraphSearchDto.patterns':
            'the limit is a setting, TRIPLE_SEARCH_MAX_PATTERNS, which the search checks',
          'SubjectGraphPatternDto.objects':
            'the limit is a setting over all patterns, TRIPLE_SEARCH_MAX_OBJECTS, which the search checks',
        },
      },
    );
  });

  it('checks every id and cursor of a body or a query with @IsDatabaseId()', () => {
    // Without it PostgreSQL refuses the value, which answers 500.
    const ids = requestFields().filter(({ property }) =>
      /(^i|[a-z]I)ds?$|[cC]ursor$/.test(property),
    );
    expect(ids.map(({ name }) => name)).toContain('TripleTransactionDto.deleteTripleIds');
    expectOnly(
      ids.filter(({ rules }) => !rules.has('isDatabaseId')).map(({ name }) => name),
      {
        accepted: {
          'ShapeDefinitionDto.id': "the caller's name for a JSON shape, not an id of the database",
        },
      },
    );
  });

  it('checks every parameter of a path with DatabaseIdPipe', () => {
    // The ids of a path are no DTO fields, so the ValidationPipe passes them as they are (#67). A
    // parameter counts by the path of its route, however the handler reads it.
    const scanner = new MetadataScanner();
    const parameters = collectControllers(AppModule.forRoot()).flatMap((controller) => {
      const prototype = controller.prototype as Record<string, () => unknown>;
      return scanner.getAllMethodNames(prototype).flatMap((handler) => {
        const paths = [controller, prototype[handler]!].flatMap(
          (target) => (Reflect.getMetadata(PATH_METADATA, target) ?? []) as string | string[],
        );
        const routeArguments = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, handler) ??
          {}) as Record<string, { data?: string; pipes: unknown[] }>;
        const checked = Object.entries(routeArguments)
          .filter(([key]) => key.startsWith(`${RouteParamtypes.PARAM}:`))
          .filter(([, { pipes }]) => pipes.includes(DatabaseIdPipe))
          .map(([, { data }]) => data);
        return paths
          .flatMap((path) => [...path.matchAll(/:(\w+)/g)].map(([, name]) => name!))
          .map((name) => ({
            name: `${controller.name}.${handler} ${name}`,
            checked: checked.includes(name),
          }));
      });
    });
    expect(parameters.map(({ name }) => name)).toContain(
      'TriplesController.getTripleById tripleId',
    );
    expect(parameters.filter(({ checked }) => !checked)).toEqual([]);
  });
});

type Constructor = new (...args: never[]) => unknown;

interface RequestField {
  /** `Dto.property` */
  name: string;
  property: string;
  /** The types and the names of its class-validator rules. */
  rules: Set<string>;
  isArray: boolean;
  /** The DTO of the field, or of the items of the array. */
  nested: Constructor | undefined;
}

/** The fields of every DTO that a body or a query has, those of nested DTOs included. A field without a rule is refused (`forbidNonWhitelisted`). */
function requestFields(): RequestField[] {
  const seen = new Set<Constructor>();
  const fields: RequestField[] = [];
  const visit = (dto: Constructor): void => {
    if (seen.has(dto)) return;
    seen.add(dto);
    const metadata = getMetadataStorage().getTargetValidationMetadatas(dto, '', true, false);
    for (const property of new Set(metadata.map((rule) => rule.propertyName))) {
      const rules = new Set(
        metadata
          .filter((rule) => rule.propertyName === property)
          .flatMap((rule) => [rule.type, ...(rule.name ? [rule.name] : [])]),
      );
      const nested = defaultMetadataStorage.findTypeMetadata(dto, property)?.typeFunction() as
        | Constructor
        | undefined;
      fields.push({
        name: `${dto.name}.${property}`,
        property,
        rules,
        nested,
        isArray:
          rules.has('isArray') ||
          Reflect.getMetadata('design:type', dto.prototype as object, property) === Array,
      });
      if (nested) visit(nested);
    }
  };
  for (const parameter of dtoParameters(AppModule.forRoot())) visit(parameter.type as Constructor);
  return fields;
}
