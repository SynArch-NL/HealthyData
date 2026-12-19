import { BadRequestException } from '@nestjs/common';

/**
 * What HD takes as an IRI (ADR 0009). An IRI reference holds no whitespace or other control
 * character (U+0000 to U+0020, U+007F to U+009F), none of `<>"{}|^`, the backtick or the
 * backslash, and no `%` that does not start a percent-encoding: the characters that the IRIREF of
 * Turtle and N-Triples refuses, and those that RFC 3987 does not allow. An absolute IRI starts with
 * a scheme as well. The authority and the path are not parsed further: a host such as `a.1` is an
 * IRI too. A lone surrogate is the API's to refuse (#176), as in any text.
 */
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const REFUSED = /[\u0000-\u0020\u007F-\u009F<>"{}|^`\\]|%(?![0-9A-Fa-f]{2})/;

const IRI_CHARACTERS =
  'no whitespace or control characters, none of <>"{}|^`\\, and a % only in a percent-encoding';

/** Whether `value` is an IRI reference, absolute or relative, such as `../a` or `#x`. */
export function isIriReference(value: string): boolean {
  return !REFUSED.test(value);
}

/** Whether `value` is an absolute IRI: a scheme, then an IRI reference. */
export function isAbsoluteIri(value: string): boolean {
  return SCHEME.test(value) && isIriReference(value);
}

/** An absolute IRI without leading and trailing whitespace, or a `400`. */
export function normalizeAndValidateAbsoluteIri(value: string, fieldName: string): string {
  const normalizedValue = value.trim();

  if (normalizedValue.length === 0) {
    throw new BadRequestException(`${fieldName} must not be empty`);
  }

  if (!isAbsoluteIri(normalizedValue)) {
    throw new BadRequestException(
      `${fieldName} must be an absolute IRI: a scheme such as https:, then ${IRI_CHARACTERS}`,
    );
  }

  return normalizedValue;
}

/**
 * An IRI reference without leading and trailing whitespace, or a `400`: the lexical form of an
 * `xsd:anyURI` literal, which may be relative.
 */
export function normalizeAndValidateIriReference(value: string, fieldName: string): string {
  const normalizedValue = value.trim();

  if (normalizedValue.length === 0) {
    throw new BadRequestException(`${fieldName} must not be empty`);
  }

  if (!isIriReference(normalizedValue)) {
    throw new BadRequestException(`${fieldName} must be an IRI reference: ${IRI_CHARACTERS}`);
  }

  return normalizedValue;
}
