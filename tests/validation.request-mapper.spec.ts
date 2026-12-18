import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { ShapePropertyDefinitionDto } from '../src/api/validation/validation.contracts';
import { toShapeDefinition } from '../src/api/validation/validation.request-mapper';

describe('validation request mapper', () => {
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
