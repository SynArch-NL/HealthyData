import { describe, expect, it } from 'vitest';

import { MAX_BODY_DEPTH, nestsDeeperThan } from '../../src/common/json-depth';

describe('nestsDeeperThan', () => {
  it.each([
    ['a scalar', 'x', 0, false],
    ['null', null, 0, false],
    ['an empty object at the limit', {}, 1, false],
    ['an object one level past the limit', { a: {} }, 1, true],
    ['arrays at the limit', [[[]]], 3, false],
    ['arrays one level past the limit', [[[[]]]], 3, true],
    ['a deep branch next to shallow ones', { a: 1, b: [1, 2], c: { d: { e: [] } } }, 3, true],
    ['a wide body within the limit', Array.from({ length: 100_000 }, () => [{}]), 3, false],
    [
      'the last of many branches past the limit',
      [...Array.from({ length: 1000 }, () => [[]]), [[[[]]]]],
      3,
      true,
    ],
  ] as const)('judges %s', (_case, value, limit, deeper) => {
    expect(nestsDeeperThan(value, limit)).toBe(deeper);
  });

  it('judges a body a million levels deep without running out of stack', () => {
    expect(
      nestsDeeperThan(
        JSON.parse(`{"items":${'['.repeat(1_000_000)}${']'.repeat(1_000_000)}}`),
        MAX_BODY_DEPTH,
      ),
    ).toBe(true);
  });
});
