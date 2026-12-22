import { RequestMethod } from '@nestjs/common';
import {
  METHOD_METADATA,
  PARAMTYPES_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { describe, expect, it } from 'vitest';

import { collectControllers } from '../scripts/dto-validation-metadata';
import {
  BEST_EFFORT_ITEM_MAX,
  BODY_VALUES_MARGIN,
  bodyValuesByRoute,
  COMPONENT_MAX,
  IN_VALUE_MAX,
  maxBodyValues,
  TRIPLE_MAX,
  TRIPLE_MIN_BYTES_PER,
} from '../src/api/request-body-values';
import {
  CreateTripleBatchDto,
  CreateTripleDto,
  SubjectGraphSearchDto,
  TripleTransactionDto,
} from '../src/api/triples/triples.contracts';
import { ValidateSubjectAgainstShapeDto } from '../src/api/validation/validation.contracts';
import { AppModule } from '../src/app.module';
import {
  countJson,
  DENSEST_BEST_EFFORT_ITEM,
  DENSEST_TRIPLE,
  largestBestEffortItem,
  largestComponent,
  largestInValue,
  largestShapeProperty,
  largestTriple,
} from './body-values.helper';
import { testConfig } from './test-config.helper';

// #251: the most JSON values of a request body, and of them objects and arrays, derive from the
// settings that bound the requests of its route. The largest request that each route takes at its
// maxima has no more; with a constant one too low, a case here has more.
// tests/request-bounds.e2e-spec.ts shows that HD takes these forms.

const MIB = 1024 * 1024;
const KINDS = ['values', 'containers'] as const;
/** The settings with each maximum at 1, but those given. */
const settings = (maxima: Record<string, number>) =>
  testConfig({
    TRIPLE_BATCH_MAX_ITEMS: '1',
    TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS: '1',
    TRIPLE_TRANSACTION_MAX_INSERTS: '1',
    TRIPLE_TRANSACTION_MAX_DELETES: '1',
    TRIPLE_SEARCH_MAX_PATTERNS: '1',
    TRIPLE_SEARCH_MAX_OBJECTS: '1',
    VALIDATION_SHAPE_MAX_PROPERTIES: '1',
    VALIDATION_SHAPE_MAX_IN_VALUES: '1',
    ...Object.fromEntries(Object.entries(maxima).map(([name, value]) => [name, String(value)])),
  });
const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));

describe('bodyValuesByRoute', () => {
  it('counts the values of the largest and the densest forms', () => {
    expect(countJson(largestTriple(0))).toEqual(TRIPLE_MAX);
    expect(countJson(largestComponent(0))).toEqual(COMPONENT_MAX);
    expect(countJson(largestInValue(0))).toEqual(IN_VALUE_MAX);
    expect(countJson(largestBestEffortItem(0))).toEqual(BEST_EFFORT_ITEM_MAX);
    // With its comma in an array.
    const bytes = JSON.stringify(DENSEST_TRIPLE).length + 1;
    const densest = countJson(DENSEST_TRIPLE);
    for (const kind of KINDS) {
      expect(bytes / densest[kind], kind).toBeGreaterThanOrEqual(TRIPLE_MIN_BYTES_PER[kind]);
    }
  });

  it('gives each route that takes a body the numbers of docs/api/api-layer.md with the defaults', () => {
    const values = (route: string, at8: string, at64: string) => [route, at8, at64];
    const of = (bodyLimit: number) =>
      [...bodyValuesByRoute(testConfig(), bodyLimit)].map(
        ([route, most]) => `${route}: ${most.values} / ${most.containers}`,
      );
    const expected = [
      values('POST /triples', '112 / 104', '112 / 104'),
      values('POST /triples/batch', '762700 / 441605', '3000100 / 1000100'),
      values('POST /triples/transaction', '1012700 / 441605', '3250100 / 1000100'),
      values('POST /triples/subjects/search', '50240 / 10160', '50240 / 10160'),
      values('POST /validation/subjects/:subjectValueListId', '78100 / 12100', '78100 / 12100'),
    ];
    expect(of(8 * MIB)).toEqual(expected.map(([route, at8]) => `${route}: ${at8}`));
    expect(of(64 * MIB)).toEqual(expected.map(([route, , at64]) => `${route}: ${at64}`));
    // A route that takes no body has the largest.
    expect(maxBodyValues(testConfig(), 8 * MIB)).toEqual({
      values: 1_012_700,
      containers: 441_605,
    });
  });

  it('has the routes whose handler takes a body, and only those', () => {
    expect(bodyRoutes()).toEqual({
      'POST /triples': CreateTripleDto,
      'POST /triples/batch': CreateTripleBatchDto,
      'POST /triples/transaction': TripleTransactionDto,
      'POST /triples/subjects/search': SubjectGraphSearchDto,
      'POST /validation/subjects/:subjectValueListId': ValidateSubjectAgainstShapeDto,
    });
    expect([...bodyValuesByRoute(testConfig(), MIB).keys()].sort()).toEqual(
      Object.keys(bodyRoutes()).sort(),
    );
  });

  it('takes the largest request of each route at its maxima', () => {
    const cases: [string, ReturnType<typeof settings>, unknown][] = [
      ['POST /triples', settings({}), largestTriple(0)],
      [
        'POST /triples/batch',
        settings({ TRIPLE_BATCH_MAX_ITEMS: 1000 }),
        { mode: 'all-or-nothing', includeItems: false, items: times(1000, largestTriple) },
      ],
      [
        // Items that fail alone, each with the most values that the ValidationPipe takes.
        'POST /triples/batch',
        settings({ TRIPLE_BATCH_MAX_ITEMS: 1000, TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS: 1000 }),
        { mode: 'best-effort', includeItems: false, items: times(1000, largestBestEffortItem) },
      ],
      [
        'POST /triples/transaction',
        settings({ TRIPLE_TRANSACTION_MAX_INSERTS: 1000, TRIPLE_TRANSACTION_MAX_DELETES: 500 }),
        {
          insert: times(1000, largestTriple),
          deleteTripleIds: times(500, (index) => String(index + 1)),
          dryRun: true,
          expectedStateHash: 'a'.repeat(64),
        },
      ],
      [
        // Each predicate counted as a component of the most values.
        'POST /triples/subjects/search',
        settings({ TRIPLE_SEARCH_MAX_PATTERNS: 50, TRIPLE_SEARCH_MAX_OBJECTS: 50_000 }),
        {
          patterns: times(50, (index) => ({
            predicate: largestComponent(index),
            objects: times(1000, largestComponent),
          })),
          limit: 10,
          cursor: '1',
          includeMetadata: true,
        },
      ],
      [
        'POST /validation/subjects/:subjectValueListId',
        settings({
          VALIDATION_SHAPE_MAX_PROPERTIES: 10_000,
          VALIDATION_SHAPE_MAX_IN_VALUES: 12_000,
        }),
        {
          shape: {
            id: 'https://example.org/shapes/Largest',
            targetClass: 'https://example.org/Largest',
            properties: times(10_000, (index) => largestShapeProperty(index < 2_000 ? 6 : 0)),
            source: 'code',
            description: 'The largest JSON shape',
          },
        },
      ],
    ];
    for (const [route, config, body] of cases) {
      const counted = countJson(body);
      const most = bodyValuesByRoute(config, 64 * MIB).get(route)!;
      for (const kind of KINDS) {
        expect(counted[kind], `${route}: ${kind}`).toBeLessThanOrEqual(most[kind]);
        // Close to it: what is left is the margin for the fields beside the arrays.
        expect(counted[kind], `${route}: ${kind}`).toBeGreaterThanOrEqual(
          most[kind] - BODY_VALUES_MARGIN[kind],
        );
      }
    }
  });

  it('takes a best-effort batch of the densest items at its maximum, whatever the body limit', () => {
    // Items that fail alone can have fewer bytes per object than a triple that HD stores: the
    // body limit does not bound their count, the maximum of a best-effort batch does.
    const config = settings({ TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS: 10_000 });
    for (const [bodyLimit, item] of [
      [512 * 1024, DENSEST_BEST_EFFORT_ITEM],
      [64 * 1024 * 1024, largestBestEffortItem(0)],
    ] as const) {
      const body = { mode: 'best-effort', items: times(10_000, () => item) };
      expect(JSON.stringify(body).length).toBeLessThanOrEqual(bodyLimit);
      const counted = countJson(body);
      const most = bodyValuesByRoute(config, bodyLimit).get('POST /triples/batch')!;
      for (const kind of KINDS) expect(counted[kind], kind).toBeLessThanOrEqual(most[kind]);
    }
  });

  it('takes a batch of the densest triples up to the body limit', () => {
    // A maximum of items far above what the body limit holds: the body limit bounds the values.
    const config = settings({ TRIPLE_BATCH_MAX_ITEMS: 1_000_000 });
    const bodyLimit = MIB;
    const item = JSON.stringify(DENSEST_TRIPLE);
    const count = Math.floor((bodyLimit - '{"items":[]}'.length + 1) / (item.length + 1));
    const text = `{"items":[${times(count, () => item).join(',')}]}`;
    expect(text.length).toBeLessThanOrEqual(bodyLimit);
    const counted = countJson(JSON.parse(text));
    const most = bodyValuesByRoute(config, bodyLimit).get('POST /triples/batch')!;
    for (const kind of KINDS) {
      expect(counted[kind], kind).toBeLessThanOrEqual(most[kind]);
      expect(counted[kind], kind).toBeGreaterThan(most[kind] * 0.95);
    }
  });
});

type Constructor = abstract new (...args: never[]) => unknown;

/** The routes of the app whose handler takes a whole `@Body()`, as `METHOD /path`, with its DTO. */
function bodyRoutes(): Record<string, unknown> {
  return Object.fromEntries(
    collectControllers(AppModule.forRoot()).flatMap((controller: Constructor) => {
      const prefix = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
      return Object.getOwnPropertyNames(controller.prototype).flatMap((name) => {
        const handler = (controller.prototype as Record<string, object>)[name]!;
        const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        if (name === 'constructor' || path === undefined) return [];
        const routeArguments = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, name) ??
          {}) as Record<string, { index: number; data?: unknown }>;
        const body = Object.entries(routeArguments).find(
          ([key, argument]) =>
            Number(key.split(':')[0]) === RouteParamtypes.BODY && argument.data === undefined,
        );
        if (body === undefined) return [];
        const types = Reflect.getMetadata(
          PARAMTYPES_METADATA,
          controller.prototype,
          name,
        ) as unknown[];
        const method =
          RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
        const url = `/${prefix}/${path}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
        return [[`${method} ${url}`, types[body[1].index]]];
      });
    }),
  );
}
