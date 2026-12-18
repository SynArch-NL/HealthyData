import { BadRequestException, Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { toHttpErrorSummary } from '../../src/common/errors/http-error.util';

describe('toHttpErrorSummary', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps the status and message of an HTTP error, which is meant for the caller', () => {
    expect(
      toHttpErrorSummary(new BadRequestException('object must be an object'), 'fallback'),
    ).toEqual({ statusCode: 400, message: 'object must be an object' });
  });

  it('answers an unexpected error with the fixed message and keeps its text in the log', () => {
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const summary = toHttpErrorSummary(
      new TypeError("Cannot read properties of undefined (reading 'type')"),
      'Unexpected batch processing error',
    );
    expect(summary).toEqual({ statusCode: 500, message: 'Unexpected batch processing error' });
    expect(String(errors.mock.calls[0]?.[0])).toContain(
      "Cannot read properties of undefined (reading 'type')",
    );
  });
});
