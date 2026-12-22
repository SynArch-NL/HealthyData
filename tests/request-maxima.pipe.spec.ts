import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { RequestMaximaPipe } from '../src/api/request-maxima.pipe';
import {
  CreateTripleBatchDto,
  CreateTripleDto,
  SubjectGraphSearchDto,
  TripleTransactionDto,
} from '../src/api/triples/triples.contracts';
import { ValidateSubjectAgainstShapeDto } from '../src/api/validation/validation.contracts';
import { testConfig } from './test-config.helper';

// #251: the pipe counts the arrays of a body against their maxima before the ValidationPipe
// validates their items, and then refuses an array where a DTO declares an object. The e2e side,
// that the ValidationPipe never gets such a body, is in tests/request-bounds.e2e-spec.ts.

const pipe = new RequestMaximaPipe(
  testConfig({
    TRIPLE_BATCH_MAX_ITEMS: '3',
    TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS: '2',
    TRIPLE_TRANSACTION_MAX_INSERTS: '3',
    TRIPLE_TRANSACTION_MAX_DELETES: '2',
    TRIPLE_SEARCH_MAX_PATTERNS: '2',
    TRIPLE_SEARCH_MAX_OBJECTS: '3',
    VALIDATION_SHAPE_MAX_PROPERTIES: '2',
    VALIDATION_SHAPE_MAX_IN_VALUES: '3',
  }),
);
type Metatype = NonNullable<Parameters<RequestMaximaPipe['transform']>[1]['metatype']>;
const body = (metatype: Metatype, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype });

/** Throws for an index of an array, which `unread` does not let be read or looked for. */
const refuseIndex = (key: string | symbol): void => {
  if (typeof key === 'string' && /^\d+$/.test(key)) throw new Error(`element ${key} was read`);
};

/**
 * An array of the longest length JavaScript has, whose elements throw when they are read or looked
 * for: one that the pipe refuses at once reads no element, so its time does not grow with their
 * number. `reduce`, `forEach` and `some` look for each element before they read it and skip one
 * that is missing, as every element here is; without the `has` trap they would read none and go on
 * through every index.
 */
const unread = (length = 2 ** 32 - 1): unknown[] =>
  new Proxy(new Array<unknown>(length), {
    get(target, key, receiver) {
      refuseIndex(key);
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      refuseIndex(key);
      return Reflect.has(target, key);
    },
  });

describe('RequestMaximaPipe', () => {
  it('refuses an array above its maximum without reading an element, naming the maximum', () => {
    const shape = (properties: unknown[]) => ({ shape: { properties } });
    const cases: [Metatype, unknown, string][] = [
      [CreateTripleBatchDto, { items: unread() }, 'items must contain at most 3 items'],
      [
        CreateTripleBatchDto,
        { mode: 'best-effort', items: unread(3) },
        'items must contain at most 2 items in a best-effort batch, which validates each item on its own',
      ],
      [TripleTransactionDto, { insert: unread() }, 'insert must contain at most 3 triples'],
      [
        TripleTransactionDto,
        { insert: [], deleteTripleIds: unread() },
        'deleteTripleIds must contain at most 2 IDs',
      ],
      [SubjectGraphSearchDto, { patterns: unread() }, 'patterns must contain at most 2 patterns'],
      // The objects and in values count over the patterns and properties within their maximum.
      [
        SubjectGraphSearchDto,
        { patterns: [{ objects: unread(1) }, { objects: unread() }] },
        'the patterns must contain at most 3 objects together',
      ],
      [
        ValidateSubjectAgainstShapeDto,
        shape(unread()),
        'shape.properties must contain at most 2 properties',
      ],
      [
        ValidateSubjectAgainstShapeDto,
        shape([{ in: unread(1) }, { in: unread() }]),
        'shape.properties must contain at most 3 in values together',
      ],
    ];

    for (const [metatype, value, message] of cases) {
      expect(() => body(metatype, value), message).toThrow(new BadRequestException(message));
    }
  });

  it('passes a body within its maxima on as it is, for the ValidationPipe', () => {
    const objects = (count: number) => Array.from({ length: count }, () => ({}));
    const within: [Metatype, unknown][] = [
      [CreateTripleBatchDto, { items: objects(3) }],
      [CreateTripleBatchDto, { mode: 'best-effort', items: objects(2) }],
      // Not a DTO's array: its elements are not read.
      [TripleTransactionDto, { insert: objects(3), deleteTripleIds: unread(2) }],
      [SubjectGraphSearchDto, { patterns: [{ objects: objects(2) }, { objects: objects(1) }] }],
      [ValidateSubjectAgainstShapeDto, { shape: { properties: [{ in: objects(3) }, {}] } }],
    ];
    for (const [metatype, value] of within) expect(body(metatype, value)).toBe(value);
  });

  it('refuses an array where a DTO of a body within its maxima declares an object', () => {
    // tests/request-body-shape.spec.ts checks every place; here, that the pipe looks for one.
    const cases: [Metatype, unknown, string][] = [
      [CreateTripleDto, { subject: [{}] }, 'subject must be an object'],
      [CreateTripleBatchDto, { items: [{}, [{}]] }, 'items.1 must be an object'],
      [
        SubjectGraphSearchDto,
        { patterns: [[1, 2, 3, 4], { objects: 'four' }] },
        'patterns.0 must be an object',
      ],
      [
        ValidateSubjectAgainstShapeDto,
        { shape: [{ properties: unread() }] },
        'shape must be an object',
      ],
      // A body that is itself an array: its elements are not read.
      [CreateTripleBatchDto, unread(), 'Request body must be an object'],
      [CreateTripleDto, [{}], 'Request body must be an object'],
    ];
    for (const [metatype, value, message] of cases) {
      expect(() => body(metatype, value), message).toThrow(new BadRequestException(message));
    }
  });

  it('leaves what is not an array of a known body to the ValidationPipe', () => {
    // Missing, of another type, or an element of another type: the ValidationPipe refuses them.
    const others: [Metatype, unknown][] = [
      [CreateTripleBatchDto, undefined],
      [CreateTripleBatchDto, { items: { length: 4 } }],
      [TripleTransactionDto, { insert: 'four', deleteTripleIds: null }],
      [SubjectGraphSearchDto, { patterns: [1, { objects: 'four' }] }],
      [ValidateSubjectAgainstShapeDto, { shape: { properties: [null, { in: { length: 4 } }] } }],
      // An unknown mode has the maximum of every batch; the ValidationPipe refuses the mode.
      [CreateTripleBatchDto, { mode: 'some-mode', items: [{}, {}, {}] }],
      // A body of another DTO.
      [CreateTripleDto, { items: unread() }],
    ];
    for (const [metatype, value] of others) expect(body(metatype, value)).toBe(value);
    // Only a body: a query or a parameter is not counted.
    const query = { items: unread() };
    expect(pipe.transform(query, { type: 'query', metatype: CreateTripleBatchDto })).toBe(query);
  });
});
