import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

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
});
