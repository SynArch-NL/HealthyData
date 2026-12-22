import { describe, expect, it } from 'vitest';

import {
  BODY_VALUES_MARGIN,
  COMPONENT_MAX,
  maxBodyValues,
  TRIPLE_MAX,
  TRIPLE_MIN_BYTES_PER,
} from '../src/api/request-body-values';
import {
  countJson,
  DENSEST_TRIPLE,
  largestComponent,
  largestShapeProperty,
  largestTriple,
} from './body-values.helper';
import { testConfig } from './test-config.helper';

// #251: the most JSON values of a request body, and of them objects and arrays, derive from the
// settings that bound a request. The largest request that each route takes at its maxima has no
// more; with a constant one too low, a case here has more. tests/request-bounds.e2e-spec.ts shows
// that HD takes these forms.

const MIB = 1024 * 1024;
const KINDS = ['values', 'containers'] as const;
/** The settings with each maximum at 1, but those given. */
const settings = (maxima: Record<string, number>) =>
  testConfig({
    TRIPLE_BATCH_MAX_ITEMS: '1',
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

describe('maxBodyValues', () => {
  it('counts the values of the largest and the densest forms', () => {
    expect(countJson(largestTriple(0))).toEqual(TRIPLE_MAX);
    expect(countJson(largestComponent(0))).toEqual(COMPONENT_MAX);
    // With its comma in an array.
    const bytes = JSON.stringify(DENSEST_TRIPLE).length + 1;
    const densest = countJson(DENSEST_TRIPLE);
    for (const kind of KINDS) {
      expect(bytes / densest[kind], kind).toBeGreaterThanOrEqual(TRIPLE_MIN_BYTES_PER[kind]);
    }
  });

  it('is 1,012,700 values and 441,605 objects and arrays with the defaults, as docs/api/api-layer.md says', () => {
    expect(maxBodyValues(testConfig(), 8 * MIB)).toEqual({
      values: 1_012_700,
      containers: 441_605,
    });
    expect(maxBodyValues(testConfig(), 64 * MIB)).toEqual({
      values: 3_250_100,
      containers: 1_000_100,
    });
  });

  it('takes the largest request of each route at its maxima', () => {
    const cases: [string, ReturnType<typeof settings>, unknown][] = [
      [
        'a batch',
        settings({ TRIPLE_BATCH_MAX_ITEMS: 1000 }),
        { mode: 'all-or-nothing', includeItems: false, items: times(1000, largestTriple) },
      ],
      [
        'a transaction',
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
        'a subject search',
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
        'a JSON shape',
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
      const most = maxBodyValues(config, 64 * MIB);
      for (const kind of KINDS) {
        expect(counted[kind], `${route}: ${kind}`).toBeLessThanOrEqual(most[kind]);
        // Close to it: what is left is the margin for the fields beside the arrays.
        expect(counted[kind], `${route}: ${kind}`).toBeGreaterThan(
          most[kind] - BODY_VALUES_MARGIN[kind],
        );
      }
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
    const most = maxBodyValues(config, bodyLimit);
    for (const kind of KINDS) {
      expect(counted[kind], kind).toBeLessThanOrEqual(most[kind]);
      expect(counted[kind], kind).toBeGreaterThan(most[kind] * 0.95);
    }
  });
});
