import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  looksLikeDateTimeLexicalForm,
  normalizeAndValidateDateTimeLiteral,
  normalizeDateTimeForOneDbStorage,
} from '../../../src/domain/lexical/date-time';
import { looksLikeAbsoluteUri, normalizeAndValidateAbsoluteUri } from '../../../src/domain/lexical/uri';

describe('shared lexical helpers', () => {
  it('normalizes xsd:dateTime values consistently for API and OneDB storage paths', () => {
    expect(normalizeAndValidateDateTimeLiteral('2026-04-15T15:45:00+02:00', 'object.value')).toBe(
      '2026-04-15T13:45:00.000Z',
    );
    expect(normalizeDateTimeForOneDbStorage('2026-04-15T15:45:00+02:00', 'xsd:dateTime values')).toBe(
      '2026-04-15 13:45:00.000',
    );
    expect(looksLikeDateTimeLexicalForm('2026-04-15T15:45:00+02:00')).toBe(true);
    expect(looksLikeDateTimeLexicalForm('2026-04-15T15:45:00')).toBe(true);
    expect(() => normalizeAndValidateDateTimeLiteral('2026-04-15T15:45:00', 'object.value')).toThrow(
      BadRequestException,
    );
  });

  it('applies one absolute-URI validation rule across callers', () => {
    expect(normalizeAndValidateAbsoluteUri('  https://example.org/a  ', 'subject.value')).toBe('https://example.org/a');
    expect(looksLikeAbsoluteUri('https://example.org/a')).toBe(true);
    expect(looksLikeAbsoluteUri('relative/path')).toBe(false);
    expect(() => normalizeAndValidateAbsoluteUri('relative/path', 'subject.value')).toThrow(BadRequestException);
  });
});
