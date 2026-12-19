import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { toShapeDefinition as toShapeDefinitionWithin } from '../src/api/validation/validation.request-mapper';

/** The mapper with the default maxima of `VALIDATION_SHAPE_MAX_PROPERTIES` and `..._IN_VALUES`. */
const toShapeDefinition = (shape: Parameters<typeof toShapeDefinitionWithin>[0]) =>
  toShapeDefinitionWithin(shape, { maxProperties: 1000, maxInValues: 1000 });

// vi.mock is hoisted above the imports. The parser fails with an error of HD's own, not with a refusal of the input (#174).
vi.mock('../src/api/triples/triple-rdf-term-parser', () => ({
  parseTripleBodyComponent: () => {
    throw new TypeError('rawValue.trim is not a function');
  },
}));

describe('validation request mapper, unexpected errors', () => {
  // The exception filter answers an error that is not an HttpException with 500 and without its text
  // (tests/common/all-exceptions.filter.spec.ts); this test shows that the mapper leaves it to the filter.
  it('rethrows an error of the parser that is not a refusal, instead of turning it into a 400', () => {
    const shape = {
      id: 'https://example.org/shapes/S',
      targetClass: 'https://example.org/C',
      properties: [{ path: 'https://example.org/p', in: [{ term: '"a"' }] }],
    };
    let thrown: unknown;
    try {
      toShapeDefinition(shape);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(TypeError);
    expect(thrown).not.toBeInstanceOf(BadRequestException);
  });
});
