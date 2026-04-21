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
