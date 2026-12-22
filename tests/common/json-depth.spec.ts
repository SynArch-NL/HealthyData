import { describe, expect, it } from 'vitest';

import {
  exceededJsonLimit,
  type JsonBodyLimits,
  MAX_BODY_DEPTH,
  MAX_OBJECT_MEMBERS,
} from '../../src/common/json-depth';

/** The limits given, and none of the others. */
const only = (limits: Partial<JsonBodyLimits>): JsonBodyLimits => ({
  depth: Infinity,
  values: Infinity,
  containers: Infinity,
  members: Infinity,
  ...limits,
});

describe('exceededJsonLimit', () => {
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
  ] as const)('judges the depth of %s', (_case, value, depth, deeper) => {
    expect(exceededJsonLimit(value, only({ depth }))).toBe(deeper ? 'depth' : undefined);
  });

  it('judges a body a million levels deep without running out of stack', () => {
    expect(
      exceededJsonLimit(
        JSON.parse(`{"items":${'['.repeat(1_000_000)}${']'.repeat(1_000_000)}}`),
        only({ depth: MAX_BODY_DEPTH }),
      ),
    ).toBe('depth');
  });

  it.each([
    // Each object, array, string, number, boolean and null counts once, the body itself included.
    ['a scalar', 'x', 1],
    ['null', null, 1],
    ['an empty object', {}, 1],
    ['an empty array', [], 1],
    ['a nested body', { a: [1, null, { b: true, c: 'x' }], d: {} }, 8],
    ['a wide array', Array.from({ length: 100_000 }, () => 0), 100_001],
  ] as const)('counts the values of %s', (_case, value, values) => {
    expect(exceededJsonLimit(value, only({ values }))).toBeUndefined();
    expect(exceededJsonLimit(value, only({ values: values - 1 }))).toBe('values');
  });

  it.each([
    ['a scalar', 'x', 0],
    ['an empty object', {}, 1],
    ['a nested body', { a: [1, null, { b: true, c: 'x' }], d: {} }, 4],
    ['a wide array of objects', Array.from({ length: 100_000 }, () => ({})), 100_001],
  ] as const)('counts the objects and arrays of %s', (_case, value, containers) => {
    expect(exceededJsonLimit(value, only({ containers }))).toBeUndefined();
    if (containers > 0) {
      expect(exceededJsonLimit(value, only({ containers: containers - 1 }))).toBe('containers');
    }
  });

  it.each([
    ['the body', { a: 1, b: 2, c: 3 }, 3],
    ['a nested object', { a: [{ b: 1, c: 2, d: 3 }] }, 3],
    [
      'an object past many narrow ones',
      [...Array.from({ length: 1000 }, () => ({})), { a: 1, b: 2 }],
      2,
    ],
  ] as const)('judges the members of %s', (_case, value, members) => {
    expect(exceededJsonLimit(value, only({ members }))).toBeUndefined();
    expect(exceededJsonLimit(value, only({ members: members - 1 }))).toBe('members');
  });

  it('counts no array as an object of members', () => {
    expect(
      exceededJsonLimit(
        Array.from({ length: 1000 }, () => 0),
        only({ members: 1 }),
      ),
    ).toBe(undefined);
  });

  it(`takes HD's deepest and widest bodies within ${MAX_BODY_DEPTH} levels and ${MAX_OBJECT_MEMBERS} members`, () => {
    // A JSON shape whose property has an in list: six levels, and a property of seven members.
    const shape = {
      shape: {
        id: 'https://example.org/shapes/S',
        targetClass: 'https://example.org/C',
        properties: [
          {
            path: 'https://example.org/p',
            class: 'https://example.org/C',
            datatype: 'xsd:string',
            nodeKind: 'sh:Literal',
            in: [{ termType: 'literal', value: 'v', datatype: 'rdf:langString', language: 'nl' }],
            minCount: 0,
            maxCount: 1,
          },
        ],
      },
    };
    expect(exceededJsonLimit(shape, only({ depth: 6, members: 7 }))).toBeUndefined();
    expect(exceededJsonLimit(shape, only({ depth: 5 }))).toBe('depth');
    expect(exceededJsonLimit(shape, only({ members: 6 }))).toBe('members');
  });
});
