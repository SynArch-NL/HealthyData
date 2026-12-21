import { describe, expect, it } from 'vitest';

import { parseEnv } from '../src/config/env.schema';
import { TEST_ENV } from './test-config.helper';

// #151: each maximum of a request, its default and the largest value it takes.
const BOUNDS = {
  TRIPLE_BATCH_MAX_ITEMS: [250_000, 1_000_000],
  TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS: [100, 10_000],
  TRIPLE_TRANSACTION_MAX_INSERTS: [250_000, 1_000_000],
  TRIPLE_TRANSACTION_MAX_DELETES: [250_000, 1_000_000],
  TRIPLE_SUBJECT_PAGE_SIZE: [10_000, 100_000],
  VALIDATION_SHAPE_MAX_PROPERTIES: [1_000, 10_000],
  VALIDATION_SHAPE_MAX_IN_VALUES: [10_000, 12_000],
} as const;

describe('The maxima of a request', () => {
  it('have defaults that no request of a known consumer reaches', () => {
    const config = parseEnv(TEST_ENV);
    expect(
      Object.fromEntries(
        Object.keys(BOUNDS).map((name) => [name, config[name as keyof typeof BOUNDS]]),
      ),
    ).toEqual(Object.fromEntries(Object.entries(BOUNDS).map(([name, [value]]) => [name, value])));
    expect(config.TRIPLE_QUERY_MAX_OFFSET).toBe(100_000);
  });

  it.each(Object.entries(BOUNDS))('take %s from 1 to %j', (name, [, largest]) => {
    expect(parseEnv({ ...TEST_ENV, [name]: '1' })[name as keyof typeof BOUNDS]).toBe(1);
    expect(parseEnv({ ...TEST_ENV, [name]: String(largest) })[name as keyof typeof BOUNDS]).toBe(
      largest,
    );
    expect(() => parseEnv({ ...TEST_ENV, [name]: '0' })).toThrow(name);
    // An installation that sets more fails at startup, with the maximum in the message.
    expect(() => parseEnv({ ...TEST_ENV, [name]: String(largest + 1) })).toThrow(
      `${name}: Too big: expected number to be <=${largest}`,
    );
  });

  it('take an offset maximum from 0, which allows only the first page, to the largest safe integer', () => {
    expect(parseEnv({ ...TEST_ENV, TRIPLE_QUERY_MAX_OFFSET: '0' }).TRIPLE_QUERY_MAX_OFFSET).toBe(0);
    expect(
      parseEnv({ ...TEST_ENV, TRIPLE_QUERY_MAX_OFFSET: String(Number.MAX_SAFE_INTEGER) })
        .TRIPLE_QUERY_MAX_OFFSET,
    ).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => parseEnv({ ...TEST_ENV, TRIPLE_QUERY_MAX_OFFSET: '-1' })).toThrow(
      'TRIPLE_QUERY_MAX_OFFSET',
    );
  });
});
