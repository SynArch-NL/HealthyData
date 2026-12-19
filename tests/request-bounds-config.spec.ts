import { describe, expect, it } from 'vitest';

import { parseEnv } from '../src/validation/env.schema';

const base = {
  DB_HOST: 'localhost',
  DB_NAME: 'onedb',
  DB_USER: 'onedb',
  DB_SSL_MODE: 'disable',
  NODE_ENV: 'test',
  TLS_MODE: 'off',
  AUTH_DISABLED: 'true',
};

// #151: each maximum of a request, its default and the largest value it takes.
const BOUNDS = {
  TRIPLE_BATCH_MAX_ITEMS: [250_000, 1_000_000],
  TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS: [100, 10_000],
  TRIPLE_TRANSACTION_MAX_INSERTS: [250_000, 1_000_000],
  TRIPLE_TRANSACTION_MAX_DELETES: [250_000, 1_000_000],
  TRIPLE_SUBJECT_PAGE_SIZE: [10_000, 100_000],
  VALIDATION_SHAPE_MAX_PROPERTIES: [1_000, 10_000],
  VALIDATION_SHAPE_MAX_IN_VALUES: [1_000, 100_000],
} as const;

describe('The maxima of a request', () => {
  it('have defaults that no request of a known consumer reaches', () => {
    const config = parseEnv(base);
    expect(
      Object.fromEntries(
        Object.keys(BOUNDS).map((name) => [name, config[name as keyof typeof BOUNDS]]),
      ),
    ).toEqual(Object.fromEntries(Object.entries(BOUNDS).map(([name, [value]]) => [name, value])));
    expect(config.TRIPLE_QUERY_MAX_OFFSET).toBe(100_000);
  });

  it.each(Object.entries(BOUNDS))('take %s from 1 to %j', (name, [, largest]) => {
    expect(parseEnv({ ...base, [name]: '1' })[name as keyof typeof BOUNDS]).toBe(1);
    expect(parseEnv({ ...base, [name]: String(largest) })[name as keyof typeof BOUNDS]).toBe(
      largest,
    );
    expect(() => parseEnv({ ...base, [name]: '0' })).toThrow(name);
    expect(() => parseEnv({ ...base, [name]: String(largest + 1) })).toThrow(name);
  });

  it('take an offset maximum from 0, which allows only the first page, to the largest safe integer', () => {
    expect(parseEnv({ ...base, TRIPLE_QUERY_MAX_OFFSET: '0' }).TRIPLE_QUERY_MAX_OFFSET).toBe(0);
    expect(
      parseEnv({ ...base, TRIPLE_QUERY_MAX_OFFSET: String(Number.MAX_SAFE_INTEGER) })
        .TRIPLE_QUERY_MAX_OFFSET,
    ).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => parseEnv({ ...base, TRIPLE_QUERY_MAX_OFFSET: '-1' })).toThrow(
      'TRIPLE_QUERY_MAX_OFFSET',
    );
  });
});
