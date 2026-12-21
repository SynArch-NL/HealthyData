import { InvalidValueError } from '../invalid-value.error';

/**
 * What HD takes as an IRI (ADR 0009). An IRI reference holds no whitespace or other control
 * character (U+0000 to U+0020, U+007F to U+009F), none of `<>"{}|^`, the backtick or the
 * backslash, none of the bidirectional formatting characters, no line or paragraph separator, and
 * no `%` that does not start a percent-encoding: the characters that the IRIREF of Turtle and
 * N-Triples refuses, the C1 controls, those that change the order in which an IRI is displayed
 * (RFC 3987 §4.1) or break its line, and a stray `%`. An absolute IRI starts with a scheme as well.
 * RFC 3987's other limits are not checked: the authority and the path are not parsed, so a host
 * such as `a.1` is an IRI too. A lone surrogate is the API's to refuse (#176), as in any text.
 */
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
/** Whitespace and the other controls, and what the IRIREF of Turtle refuses beside them. */
const IRIREF_REFUSED = /[\u0000-\u0020\u007F-\u009F<>"{}|^`\\]/;
/**
 * The bidirectional formatting characters, Unicode's `Bidi_Control`: those that RFC 3987 §4.1
 * forbids, LRM and RLM (U+200E, U+200F) and LRE, RLE, PDF, LRO and RLO (U+202A to U+202E), and
 * those that Unicode added after RFC 3987 and that change the order in which an IRI is displayed
 * in the same way, ALM (U+061C) and the isolates LRI, RLI, FSI and PDI (U+2066 to U+2069).
 */
const BIDI_FORMATTING = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
/**
 * The line and paragraph separators (U+2028, U+2029), which break the line on which an IRI is
 * displayed; the paragraph separator also ends the bidirectional embeddings before it.
 */
const SEPARATORS = /[\u2028\u2029]/;
const STRAY_PERCENT = /%(?![0-9A-Fa-f]{2})/;
const REFUSED = new RegExp(
  [IRIREF_REFUSED, BIDI_FORMATTING, SEPARATORS, STRAY_PERCENT].map((part) => part.source).join('|'),
);
const EACH_REFUSED = new RegExp(REFUSED.source, 'g');

const IRI_CHARACTERS =
  'no whitespace, control, line or paragraph separator or bidirectional formatting characters, none of <>"{}|^`\\, and a % only in a percent-encoding';

/** Whether `value` is an IRI reference, absolute or relative, such as `../a` or `#x`. */
export function isIriReference(value: string): boolean {
  return !REFUSED.test(value);
}

/** Whether `value` is an absolute IRI: a scheme, then an IRI reference. */
export function isAbsoluteIri(value: string): boolean {
  return SCHEME.test(value) && isIriReference(value);
}

/**
 * `value` with each character that an IRI may not hold percent-encoded as UTF-8, and a stray `%` as
 * `%25`: an IRI reference, which needs no `\u` escape in Turtle or SPARQL.
 */
export function percentEncodeRefused(value: string): string {
  return value.replace(EACH_REFUSED, (character) => encodeURIComponent(character));
}

/** An absolute IRI without leading and trailing whitespace, or a `400`. */
export function normalizeAndValidateAbsoluteIri(value: string, fieldName: string): string {
  const normalizedValue = value.trim();

  if (normalizedValue.length === 0) {
    throw new InvalidValueError(`${fieldName} must not be empty`);
  }

  if (!isAbsoluteIri(normalizedValue)) {
    throw new InvalidValueError(
      `${fieldName} must be an absolute IRI: a scheme such as https:, then ${IRI_CHARACTERS}`,
    );
  }

  return normalizedValue;
}

/**
 * An IRI reference without leading and trailing whitespace, or a `400`: the lexical form of an
 * `xsd:anyURI` literal, which may be relative, and empty, as XSD allows.
 */
export function normalizeAndValidateIriReference(value: string, fieldName: string): string {
  const normalizedValue = value.trim();

  if (!isIriReference(normalizedValue)) {
    throw new InvalidValueError(`${fieldName} must be an IRI reference: ${IRI_CHARACTERS}`);
  }

  return normalizedValue;
}
