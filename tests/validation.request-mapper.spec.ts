import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { ShapePropertyDefinitionDto } from '../src/api/validation/validation.contracts';
import { toShapeDefinition as toShapeDefinitionWithin } from '../src/api/validation/validation.request-mapper';

/** The mapper with the default maxima of `VALIDATION_SHAPE_MAX_PROPERTIES` and `..._IN_VALUES`. */
const toShapeDefinition = (shape: Parameters<typeof toShapeDefinitionWithin>[0]) =>
  toShapeDefinitionWithin(shape, { maxProperties: 1000, maxInValues: 10000 });

describe('validation request mapper', () => {
  // The domain refuses the value with its own error (#143); the mapper answers it as the 400 that names
  // the shape's field, not the triple's object.
  it('names the in-value in the 400 of a value that the domain refuses', () => {
    const shape = {
      id: 'https://example.org/shapes/S',
      targetClass: 'https://example.org/C',
      properties: [{ path: 'https://example.org/p', in: [{ term: '<relative/path>' }] }],
    };
    let refusal: unknown;
    try {
      toShapeDefinition(shape);
    } catch (caught) {
      refusal = caught;
    }
    expect(refusal).toBeInstanceOf(BadRequestException);
    expect((refusal as BadRequestException).message).toMatch(
      /^shape property in-value\.term must be an absolute IRI/,
    );
  });

  // #151: the arrays of a JSON shape are bounded by settings.
  it('takes a shape up to its maxima and refuses one above them, naming the maximum', () => {
    const property = (values: number) => ({
      path: 'https://example.org/hasStatus',
      in: Array.from({ length: values }, (_, index) => ({ term: `"v${index}"` })),
    });
    const shape = (properties: ReturnType<typeof property>[]) => ({
      id: 'https://example.org/shapes/S',
      targetClass: 'https://example.org/C',
      properties,
    });
    const limits = { maxProperties: 2, maxInValues: 3 };

    expect(
      toShapeDefinitionWithin(shape([property(2), property(1)]), limits).properties,
    ).toHaveLength(2);
    expect(() =>
      toShapeDefinitionWithin(shape([property(1), property(1), property(1)]), limits),
    ).toThrow(new BadRequestException('shape.properties must contain at most 2 properties'));
    // The in values count over all properties, as the objects of the subject search do.
    expect(() => toShapeDefinitionWithin(shape([property(2), property(2)]), limits)).toThrow(
      new BadRequestException('shape.properties must contain at most 3 in values together'),
    );
  });

  it('maps valid shape count ranges unchanged', () => {
    expect(
      toShapeDefinition({
        id: 'https://example.org/shapes/ObservationShape',
        targetClass: 'https://example.org/Observation',
        properties: [
          {
            path: 'https://example.org/hasStatus',
            minCount: 1,
            maxCount: 2,
          },
        ],
      }),
    ).toEqual({
      id: 'https://example.org/shapes/ObservationShape',
      targetClass: 'https://example.org/Observation',
      properties: [
        {
          path: 'https://example.org/hasStatus',
          minCount: 1,
          maxCount: 2,
        },
      ],
    });
  });

  it('keeps the language of a language-tagged sh:in value', () => {
    const shape = toShapeDefinition({
      id: 'https://example.org/shapes/LabelShape',
      targetClass: 'https://example.org/Concept',
      properties: [
        {
          path: 'http://www.w3.org/2000/01/rdf-schema#label',
          in: [{ term: '"Alert"@NL' }, { termType: 'literal', value: 'Alert', language: 'en' }],
        },
      ],
    });

    expect(shape.properties[0]?.in).toEqual([
      { rdfTermType: 'literal', rawValue: 'Alert', rdfDatatype: 'rdf:langString', language: 'nl' },
      { rdfTermType: 'literal', rawValue: 'Alert', rdfDatatype: 'rdf:langString', language: 'en' },
    ]);
  });

  // #140: an sh:in value is parsed as the object of a triple is, so it has the canonical form of
  // the value that a write stores, and a form that a write refuses is refused here too.
  it('gives an sh:in value the canonical form of its datatype, and refuses what a write refuses', () => {
    const inValues = (...values: object[]) =>
      toShapeDefinition({
        id: 'https://example.org/shapes/S',
        targetClass: 'https://example.org/C',
        properties: [{ path: 'https://example.org/p', in: values }],
      }).properties[0]?.in;

    expect(
      inValues(
        { term: '"1.50"^^xsd:decimal' },
        { type: 'decimal', value: '+01.50' },
        { type: 'time', value: '13:45:00.100' },
        { type: 'boolean', value: '1' },
      ),
    ).toEqual([
      { rdfTermType: 'literal', rawValue: '1.5', rdfDatatype: 'xsd:decimal' },
      { rdfTermType: 'literal', rawValue: '1.5', rdfDatatype: 'xsd:decimal' },
      { rdfTermType: 'literal', rawValue: '13:45:00.1', rdfDatatype: 'xsd:time' },
      { rdfTermType: 'literal', rawValue: true, rdfDatatype: 'xsd:boolean' },
    ]);
    for (const [value, message] of [
      [{ type: 'boolean', value: 'TRUE' }, 'shape property in-value must be a valid xsd:boolean'],
      [{ term: '"0x1F"^^xsd:double' }, 'shape property in-value.value must be a finite double'],
      [{ type: 'decimal', value: 0.0000001 }, 'shape property in-value must be a JSON number that'],
    ] as const) {
      expect(() => inValues(value), JSON.stringify(value)).toThrow(BadRequestException);
      expect(() => inValues(value), JSON.stringify(value)).toThrow(message);
    }
  });

  it('rejects shapes where minCount exceeds maxCount', () => {
    expect(() =>
      toShapeDefinition({
        id: 'https://example.org/shapes/ObservationShape',
        targetClass: 'https://example.org/Observation',
        properties: [
          {
            path: 'https://example.org/hasStatus',
            minCount: 2,
            maxCount: 1,
          },
        ],
      }),
    ).toThrow(BadRequestException);
  });

  // Number() took "0x10" as 16, true as 1 and "" as 0 (#200).
  describe.each(['minCount', 'maxCount'] as const)('%s', (name) => {
    const path = 'https://example.org/hasStatus';
    const mapped = (count: unknown) =>
      toShapeDefinition({
        id: 'https://example.org/S',
        targetClass: 'https://example.org/C',
        properties: [{ path, [name]: count }],
      } as never).properties[0]?.[name];
    const errorsOf = (count: unknown) =>
      validateSync(plainToInstance(ShapePropertyDefinitionDto, { path, [name]: count })).map(
        (error) => `${error.property}: ${Object.keys(error.constraints ?? {}).join(' ')}`,
      );

    it.each([
      ['0x10'],
      ['0b11'],
      ['1e3'],
      [' 1 '],
      ['+1'],
      ['1.0'],
      ['1.5'],
      [''],
      [true],
      [false],
      [[1]],
      [{}],
      [1.5],
    ])('refuses %j, in the DTO and in the mapper', (count) => {
      expect(errorsOf(count)).toEqual([expect.stringMatching(new RegExp(`^${name}: .*isInt`))]);
      expect(() => mapped(count)).toThrow(
        `shape property ${path} has a ${name} that is not a non-negative integer`,
      );
    });

    it('refuses a negative count in both, and in the mapper the null that @IsOptional() lets through', () => {
      expect(errorsOf(-1)).toEqual([`${name}: min`]);
      for (const count of [-1, null]) {
        expect(() => mapped(count)).toThrow(BadRequestException);
      }
    });

    it('takes a JSON integer, decimal digits or no count', () => {
      for (const [count, expected] of [
        [0, 0],
        [1, 1],
        ['010', 10],
        [undefined, undefined],
      ] as const) {
        expect(errorsOf(count)).toEqual([]);
        expect(plainToInstance(ShapePropertyDefinitionDto, { path, [name]: count })[name]).toBe(
          expected,
        );
        expect(mapped(count)).toBe(expected);
      }
    });
  });

  it('compares the counts as numbers when the pipe did not convert them', () => {
    const shape = (minCount: unknown, maxCount: unknown) =>
      toShapeDefinition({
        id: 'https://example.org/S',
        targetClass: 'https://example.org/C',
        properties: [{ path: 'https://example.org/p', minCount, maxCount }],
      } as never);
    expect(shape('9', '10').properties[0]).toMatchObject({ minCount: 9, maxCount: 10 });
    expect(() => shape('10', '9')).toThrow('greater than maxCount 9');
  });
});
