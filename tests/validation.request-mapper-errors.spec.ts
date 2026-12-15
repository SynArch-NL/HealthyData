import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { toShapeDefinition } from '../src/api/validation/validation.request-mapper';

// vi.mock is hoisted above the imports. The parser fails with an error of HD's own, not with a refusal of the input (#174).
vi.mock('../src/api/triples/triple-rdf-term-parser', () => ({
  parseTripleBodyComponent: () => {
    throw new TypeError('rawValue.trim is not a function');
  },
}));


describe('validation request mapper, unexpected errors', () => {
  it('rethrows an error of the parser that is not a refusal, so that it answers 500 without its text', () => {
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
