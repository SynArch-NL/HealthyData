import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsObject, IsString, ValidateNested } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { arrayWhereObjectDeclared, nestedFields } from '../src/api/request-body-shape';
import {
  CreateTripleBatchDto,
  CreateTripleDto,
  SubjectGraphSearchDto,
  TripleTransactionDto,
} from '../src/api/triples/triples.contracts';
import { ValidateSubjectAgainstShapeDto } from '../src/api/validation/validation.contracts';

// #251: an array where a DTO of the body declares an object is refused before the body is
// validated. RequestMaximaPipe runs the walk; tests/request-bounds.e2e-spec.ts shows that the
// ValidationPipe never gets such a body.

class Leaf {
  @IsString()
  name!: string;
}

class Branch {
  @IsObject()
  @ValidateNested()
  @Type(() => Leaf)
  one!: Leaf;

  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => Leaf)
  many!: Leaf[];

  @IsString()
  plain!: string;
}

/** The ValidationPipe of `configureHttpApp`. */
const validationPipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

/** The messages of the ValidationPipe for a body, which it refuses. */
const validationMessages = async (dto: Function, body: unknown): Promise<string[]> => {
  const error: unknown = await validationPipe
    .transform(body, { type: 'body', metatype: dto as new () => unknown })
    .then(
      () => undefined,
      (refusal: unknown) => refusal,
    );
  expect(error).toBeInstanceOf(BadRequestException);
  return ((error as BadRequestException).getResponse() as { message: string[] }).message;
};

const term = { term: '<https://example.org/a>' };
const triple = { subject: term, predicate: term, object: term };
const shape = (properties: unknown) => ({
  shape: { id: 'https://example.org/s', targetClass: 'https://example.org/C', properties },
});

/**
 * The places of HD's request DTOs that declare an object: the body with `x` there, the message for
 * an array there, and whether the place is a field (not an element), where the ValidationPipe gives
 * the same message, that of the field's `@IsObject()`, for a number.
 */
const PLACES: [Function, (x: unknown) => unknown, string, boolean][] = [
  [CreateTripleDto, (x) => ({ ...triple, subject: x }), 'subject must be an object', true],
  [CreateTripleDto, (x) => ({ ...triple, object: x }), 'object must be an object', true],
  [CreateTripleBatchDto, (x) => ({ items: [triple, x] }), 'items.1 must be an object', false],
  [
    CreateTripleBatchDto,
    (x) => ({ items: [triple, { ...triple, predicate: x }] }),
    'items.1.predicate must be an object',
    true,
  ],
  [
    TripleTransactionDto,
    (x) => ({ deleteTripleIds: [], insert: [x] }),
    'insert.0 must be an object',
    false,
  ],
  [
    TripleTransactionDto,
    (x) => ({ deleteTripleIds: [], insert: [{ ...triple, subject: x }] }),
    'insert.0.subject must be an object',
    true,
  ],
  [SubjectGraphSearchDto, (x) => ({ patterns: [x] }), 'patterns.0 must be an object', false],
  [
    SubjectGraphSearchDto,
    (x) => ({ patterns: [{ predicate: x, objects: [term] }] }),
    'patterns.0.predicate must be an object',
    true,
  ],
  [
    SubjectGraphSearchDto,
    (x) => ({
      patterns: [
        { predicate: term, objects: [term] },
        { predicate: term, objects: [x] },
      ],
    }),
    'patterns.1.objects.0 must be an object',
    false,
  ],
  [ValidateSubjectAgainstShapeDto, (x) => ({ shape: x }), 'shape must be an object', true],
  [
    ValidateSubjectAgainstShapeDto,
    (x) => shape([x]),
    'shape.properties.0 must be an object',
    false,
  ],
  [
    ValidateSubjectAgainstShapeDto,
    (x) => shape([{ path: 'https://example.org/p', in: [{ value: 1 }, x] }]),
    'shape.properties.0.in.1 must be an object',
    false,
  ],
];

describe('nestedFields', () => {
  it('derives the nested fields of a DTO from its class-validator and class-transformer metadata', () => {
    expect(nestedFields(Branch)).toEqual([
      { property: 'one', each: false, dto: Leaf },
      { property: 'many', each: true, dto: Leaf },
    ]);
    expect(nestedFields(Leaf)).toEqual([]);
    expect(nestedFields(Object)).toEqual([]);
  });
});

describe('arrayWhereObjectDeclared', () => {
  it('finds an array where a DTO declares an object, as a field or as an element', () => {
    expect(arrayWhereObjectDeclared({ one: [{}], many: [] }, Branch)).toBe('one must be an object');
    expect(arrayWhereObjectDeclared({ one: {}, many: [{}, [], []] }, Branch)).toBe(
      'many.1 must be an object',
    );
    // The first one of the body, in the order of the fields and the elements.
    expect(arrayWhereObjectDeclared({ many: [[]], one: [] }, Branch)).toBe('one must be an object');
  });

  it('finds it in every place of the request DTOs of HD that declares an object', async () => {
    for (const [dto, body, message, field] of PLACES) {
      expect(arrayWhereObjectDeclared(body([{}, {}]), dto), message).toBe(message);
      expect(arrayWhereObjectDeclared(body([]), dto), message).toBe(message);
      // The ValidationPipe refuses a number there, for a field with the same message.
      const messages = await validationMessages(dto, body(1));
      if (field) expect(messages, message).toContain(message);
      // An object there is what the DTO declares.
      expect(arrayWhereObjectDeclared(body({}), dto), message).toBeUndefined();
    }
  });

  it('leaves every other value to the ValidationPipe', () => {
    for (const [dto, body] of PLACES) {
      for (const other of [1, 'x', null, true, undefined, {}]) {
        expect(arrayWhereObjectDeclared(body(other), dto)).toBeUndefined();
      }
    }
    const others: [Function, unknown][] = [
      // A body that is no object, a field of another type, and a field the DTO does not declare.
      [CreateTripleBatchDto, [[triple]]],
      [CreateTripleBatchDto, { items: { 0: [] } }],
      [CreateTripleBatchDto, { items: [triple], extra: [[]] }],
      [CreateTripleDto, { ...triple, items: [[]] }],
      [Branch, { one: { name: [[]] }, many: [{ name: [] }], plain: [[]] }],
    ];
    for (const [dto, body] of others) expect(arrayWhereObjectDeclared(body, dto)).toBeUndefined();
  });
});
