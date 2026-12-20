import { InvalidValueError } from '../invalid-value.error';
import { isCalendarDate, normalizeAndValidateDateTimeLiteral } from '../lexical/date-time';
import {
  INT_MAX,
  INT_MIN,
  integerDigitCount,
  LONG_MAX,
  LONG_MIN,
  NUMERIC_MAX_FRACTION_DIGITS,
  NUMERIC_MAX_INTEGER_DIGITS,
  SHORT_MAX,
  SHORT_MIN,
} from '../lexical/integer-ranges';
import { normalizeAndValidateAbsoluteIri, normalizeAndValidateIriReference } from '../lexical/uri';
import { RDF_NAMESPACE, XSD_NAMESPACE } from '../rdf/rdf-namespaces';
import { LEXICAL_PATTERNS, trimXsdWhitespace } from './lexical-patterns';

/** The value of a literal as HD writes it: what the parse of its datatype gives. */
export type LiteralValue = boolean | number | string;

/**
 * A literal datatype of HD: one definition for every input style, the query filters, the legacy
 * JSON shapes and the lookups of the validator (#140). The lists, unions and lookups of the
 * datatypes derive from the rows of {@link LITERAL_DATATYPES}, so the parameters keep each row's
 * own names and value: `Prefixed` its prefixed name, `Legacy` its legacy names, `Value` what its
 * parse gives.
 */
export interface LiteralDatatype<
  Prefixed extends string = string,
  Legacy extends string = string,
  Value extends LiteralValue = LiteralValue,
> {
  /** The prefixed name, as the API takes and returns it. */
  readonly prefixed: Prefixed;
  readonly iri: string;
  /** The names of the legacy `type` field; a typed literal has none. */
  readonly legacyNames: readonly Legacy[];
  /** The `type` of a parsed value: the first legacy name, or `typedLiteral`. */
  readonly storedAs: Legacy | 'typedLiteral';
  /**
   * The value of a lexical form, in its canonical form, as HD writes it; an `InvalidValueError`
   * whose message names `field` when the datatype has no such form or HD does not store it. Every
   * datatype but `xsd:string` and `xsd:anyURI` first removes XSD's whitespace at both ends
   * ({@link trimXsdWhitespace}), which gives the verdict of XSD's whitespace collapse. `xsd:anyURI`
   * trims as an IRI does, with JavaScript's `trim()`, which removes any whitespace (ADR 0009).
   */
  parse(lexicalForm: string, field: string): Value;
  /** The value of a JSON number or boolean in the legacy `value` field, as `parse` gives it. */
  parseJson(value: number | boolean, field: string): Value;
  /**
   * The canonical lexical form of a parsed value, which `parse` takes back to the same value. HD
   * returns it, except for `xsd:float`, which reads back as PostgreSQL writes its 32-bit value.
   */
  canonical(value: Value): string;
}

const BOOLEAN_FORMS = 'true, false, 1 or 0';

function parseBoolean(lexicalForm: string, field: string): boolean {
  const form = trimXsdWhitespace(lexicalForm);
  if (!LEXICAL_PATTERNS.boolean.test(form)) {
    throw new InvalidValueError(
      `${field} must be a valid xsd:boolean lexical form: ${BOOLEAN_FORMS}`,
    );
  }
  return form === 'true' || form === '1';
}

/** The canonical digits of an integer lexical form: no `+`, no leading zeros, no `-0`. */
function integerDigits(lexicalForm: string, field: string, datatype: string): string {
  const form = trimXsdWhitespace(lexicalForm);
  if (!LEXICAL_PATTERNS.integer.test(form)) {
    throw new InvalidValueError(`${field} must be a whole-number string`);
  }
  // No integer type holds more digits than PostgreSQL's numeric, and `BigInt` takes seconds to
  // parse a token of the body's size, so a longer one is refused first (#178).
  if (integerDigitCount(form) > NUMERIC_MAX_INTEGER_DIGITS) {
    throw new InvalidValueError(
      datatype === 'xsd:integer'
        ? `${field} must be an xsd:integer of at most ${NUMERIC_MAX_INTEGER_DIGITS} digits, as PostgreSQL's numeric holds`
        : `${field} must fit the ${datatype} lexical range`,
    );
  }
  return BigInt(form).toString();
}

/** The digits of a JSON integer, which JavaScript holds exactly only up to 2^53 - 1. */
function jsonIntegerDigits(value: number | boolean, field: string, datatype: string): string {
  if (typeof value !== 'number') {
    throw new InvalidValueError(`${field} must be an integer-compatible value`);
  }
  if (!Number.isInteger(value)) {
    throw new InvalidValueError(`${field} must be an integer number for datatype ${datatype}`);
  }
  if (!Number.isSafeInteger(value)) {
    throw new InvalidValueError(
      `${field} must use a string lexical form for ${datatype} values outside the safe integer range`,
    );
  }
  return String(value);
}

function inRange(digits: string, field: string, datatype: string, min: bigint, max: bigint) {
  const value = BigInt(digits);
  if (value < min || value > max) {
    throw new InvalidValueError(`${field} must fit the ${datatype} lexical range`);
  }
  return value;
}

/** A number where JavaScript holds the integer exactly, its canonical digits otherwise. */
function numberOrDigits(digits: string): number | string {
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : digits;
}

/** An integer datatype: `parse` and `parseJson` from its digits. */
function integerParses<Value extends LiteralValue>(
  datatype: string,
  value: (digits: string, field: string) => Value,
) {
  return {
    parse: (lexicalForm: string, field: string) =>
      value(integerDigits(lexicalForm, field, datatype), field),
    parseJson: (json: number | boolean, field: string) =>
      value(jsonIntegerDigits(json, field, datatype), field),
  };
}

function parseDecimal(lexicalForm: string, field: string): string {
  const form = trimXsdWhitespace(lexicalForm);
  if (!LEXICAL_PATTERNS.decimal.test(form)) {
    throw new InvalidValueError(`${field} must be a valid xsd:decimal lexical form`);
  }
  const canonical = canonicalDecimal(form);
  const unsigned = canonical.startsWith('-') ? canonical.slice(1) : canonical;
  const [integerPart = '', fractionPart = ''] = unsigned.split('.');
  // The limits of PostgreSQL's numeric, counted on the canonical value: a value beyond them would
  // fail in PostgreSQL after a dry run had accepted it (#178).
  if (
    integerPart.length > NUMERIC_MAX_INTEGER_DIGITS ||
    fractionPart.length > NUMERIC_MAX_FRACTION_DIGITS
  ) {
    throw new InvalidValueError(
      `${field} must be an xsd:decimal of at most ${NUMERIC_MAX_INTEGER_DIGITS} digits before the decimal point and ${NUMERIC_MAX_FRACTION_DIGITS} after it, as PostgreSQL's numeric holds`,
    );
  }
  return canonical;
}

/**
 * A JSON number as a decimal: JavaScript's own form of it, when that has no exponent and its
 * magnitude is a safe integer at most. Above that JavaScript holds the integer part rounded, so
 * `12345678901234567890` would be stored as `12345678901234567000`; the integer types refuse such a
 * JSON number too.
 */
function parseJsonDecimal(value: number | boolean, field: string): string {
  if (typeof value !== 'number') {
    throw new InvalidValueError(`${field} must be a decimal-compatible value`);
  }
  if (!Number.isFinite(value)) {
    throw new InvalidValueError(`${field} must be a finite number`);
  }
  const text = String(value);
  if (!LEXICAL_PATTERNS.decimal.test(text)) {
    throw new InvalidValueError(
      `${field} must be a JSON number that JavaScript writes without an exponent, not ${text}; send such a decimal as a string lexical form`,
    );
  }
  if (Math.abs(value) > Number.MAX_SAFE_INTEGER) {
    throw new InvalidValueError(
      `${field} must use a string lexical form for xsd:decimal values outside the safe integer range`,
    );
  }
  return parseDecimal(text, field);
}

/** The canonical form of a decimal lexical form: no `+`, no leading or trailing zeros, no `-0`. */
function canonicalDecimal(form: string): string {
  const negative = form.startsWith('-');
  const unsigned = negative || form.startsWith('+') ? form.slice(1) : form;
  const [integerRaw = '', fractionRaw = ''] = unsigned.split('.');
  const integerPart = withoutLeadingZeros(integerRaw);
  const fractionPart = withoutTrailingZeros(fractionRaw);
  const sign = negative && (integerPart !== '0' || fractionPart.length > 0) ? '-' : '';
  return fractionPart.length === 0
    ? `${sign}${integerPart}`
    : `${sign}${integerPart}.${fractionPart}`;
}

/** Digits without their leading zeros, `0` for none. */
function withoutLeadingZeros(digits: string): string {
  let start = 0;
  while (start < digits.length - 1 && digits.charCodeAt(start) === 48) start++;
  return digits.slice(start) || '0';
}

/**
 * Digits without their trailing zeros. A scan, not `replace(/0+$/, '')`: that regex tries every
 * position of a run of zeros that a non-zero digit ends, which takes quadratic time (#178).
 */
function withoutTrailingZeros(digits: string): string {
  let end = digits.length;
  while (end > 0 && digits.charCodeAt(end - 1) === 48) end--;
  return digits.slice(0, end);
}

/** Whether `value` is finite as `datatype` stores it: a float beyond its range is not (#182). */
function finiteAs(value: number, datatype: 'double' | 'float'): boolean {
  return Number.isFinite(datatype === 'float' ? Math.fround(value) : value);
}

/**
 * A finite `xsd:double` or `xsd:float`. The lexical form decides, not JavaScript's `Number()`,
 * which also takes `0x1F` and `Infinity` (#140).
 */
function floatingPointParses(datatype: 'double' | 'float') {
  return {
    parse: (lexicalForm: string, field: string): number => {
      const form = trimXsdWhitespace(lexicalForm);
      if (form.length === 0) throw new InvalidValueError(`${field} must not be empty`);
      const value = LEXICAL_PATTERNS.floatingPoint.test(form) ? Number(form) : Number.NaN;
      if (!finiteAs(value, datatype)) {
        throw new InvalidValueError(`${field} must be a finite ${datatype} lexical form`);
      }
      return value;
    },
    parseJson: (value: number | boolean, field: string): number => {
      if (typeof value !== 'number') {
        throw new InvalidValueError(`${field} must be a ${datatype}-compatible value`);
      }
      if (!finiteAs(value, datatype)) {
        throw new InvalidValueError(`${field} must be a finite ${datatype} value`);
      }
      return value;
    },
  };
}

function parseDate(lexicalForm: string, field: string): string {
  const form = trimXsdWhitespace(lexicalForm);
  if (!LEXICAL_PATTERNS.date.test(form)) {
    throw new InvalidValueError(`${field} must use the lexical form YYYY-MM-DD`);
  }
  const [year = 0, month = 0, day = 0] = form.split('-').map(Number);
  if (!isCalendarDate(year, month, day)) {
    throw new InvalidValueError(`${field} must be a valid xsd:date lexical form`);
  }
  return form;
}

function parseTime(lexicalForm: string, field: string): string {
  const form = trimXsdWhitespace(lexicalForm);
  if (!LEXICAL_PATTERNS.time.test(form)) {
    throw new InvalidValueError(`${field} must use the lexical form HH:MM:SS or HH:MM:SS.ssssss`);
  }
  const [hours = 0, minutes = 0, seconds = 0] = form.slice(0, 8).split(':').map(Number);
  if (hours > 23 || minutes > 59 || seconds > 59) {
    throw new InvalidValueError(`${field} must be a valid xsd:time lexical form`);
  }
  // The canonical form, as PostgreSQL writes a time back: no trailing zeros in the fraction, and no
  // fraction of zero. Two spellings of one time are then one value before the database sees them.
  return form.replace(/\.(\d*?)0+$/, (_, digits: string) => (digits ? `.${digits}` : ''));
}

function parseHexBinary(lexicalForm: string, field: string): string {
  const form = trimXsdWhitespace(lexicalForm);
  if (!LEXICAL_PATTERNS.hexBinary.test(form)) {
    throw new InvalidValueError(
      `${field} must contain an even number of hexadecimal digits for datatype hexBinary`,
    );
  }
  return form.toUpperCase();
}

/** A `parseJson` for a datatype that takes only a string: `message` follows the field. */
const stringOnly =
  (message: string) =>
  (_value: number | boolean, field: string): never => {
    throw new InvalidValueError(`${field} ${message}`);
  };

/** A datatype of the XSD namespace, by its local name; `canonical` is `String` unless given. */
function xsd<const Name extends string, const Legacy extends string, Value extends LiteralValue>(
  name: Name,
  definition: {
    legacyNames: readonly Legacy[];
    parse(lexicalForm: string, field: string): Value;
    parseJson(value: number | boolean, field: string): Value;
    canonical?(value: Value): string;
  },
): LiteralDatatype<`xsd:${Name}`, Legacy, Value> {
  return {
    prefixed: `xsd:${name}`,
    iri: `${XSD_NAMESPACE}${name}`,
    storedAs: definition.legacyNames[0] ?? 'typedLiteral',
    canonical: String,
    ...definition,
  };
}

/**
 * The literal datatypes that the API takes, one row each (#140). Every path that takes a literal of
 * one of them parses it with its row ({@link parseLiteralValue}), and the storage mapping writes
 * what the parse gives without checking it again. A row without a legacy name, `xsd:anyURI`, is a
 * typed literal: the storage mapping keeps it in the table of typed literals, with its IRI.
 *
 * The lists, unions and lookups of the datatypes derive from these rows, in their order, which is
 * the order of the Swagger enums: `SUPPORTED_RDF_LITERAL_DATATYPES` and the lookups by prefixed
 * name and IRI (`src/domain/rdf/rdf-datatype-registry.ts`), `TRIPLE_RAW_DATATYPES` and the lookup
 * by legacy name (`src/domain/triples/triple-values.ts`). The storage mapping gives each row its
 * table (`src/infrastructure/onedb-values/one-db-value.tables.ts`), keyed by its prefixed name, so
 * a row without one does not compile. Adding a datatype is adding a row here, an entry there, and
 * its table, catalog row and the uniqueness constraint of its values in `sql/OneDB Postgres.sql`
 * (AGENTS.md, "Layers").
 */
export const LITERAL_DATATYPES = [
  xsd('string', {
    legacyNames: ['string'],
    // XSD preserves the whitespace of a string.
    parse: (lexicalForm) => lexicalForm,
    parseJson: stringOnly('must be a string for datatype string'),
  }),
  xsd('boolean', {
    legacyNames: ['boolean'],
    parse: parseBoolean,
    parseJson: (value, field) => {
      if (typeof value !== 'boolean') {
        throw new InvalidValueError(`${field} must be a boolean-compatible value`);
      }
      return value;
    },
    canonical: (value) => (value ? 'true' : 'false'),
  }),
  xsd('short', {
    legacyNames: ['short'],
    ...integerParses('xsd:short', (digits, field) =>
      Number(inRange(digits, field, 'xsd:short', SHORT_MIN, SHORT_MAX)),
    ),
  }),
  xsd('int', {
    legacyNames: ['int'],
    ...integerParses('xsd:int', (digits, field) =>
      Number(inRange(digits, field, 'xsd:int', INT_MIN, INT_MAX)),
    ),
  }),
  xsd('long', {
    legacyNames: ['long'],
    ...integerParses('xsd:long', (digits, field) =>
      numberOrDigits(String(inRange(digits, field, 'xsd:long', LONG_MIN, LONG_MAX))),
    ),
  }),
  xsd('integer', {
    legacyNames: ['integer'],
    ...integerParses('xsd:integer', numberOrDigits),
  }),
  xsd('decimal', {
    legacyNames: ['decimal', 'numeric'],
    parse: parseDecimal,
    parseJson: parseJsonDecimal,
  }),
  xsd('double', {
    legacyNames: ['double'],
    ...floatingPointParses('double'),
  }),
  xsd('float', {
    legacyNames: ['float'],
    ...floatingPointParses('float'),
  }),
  xsd('date', {
    legacyNames: ['date'],
    parse: parseDate,
    parseJson: stringOnly('must be a string lexical form for datatype date'),
  }),
  xsd('time', {
    legacyNames: ['time'],
    parse: parseTime,
    parseJson: stringOnly('must be a string lexical form for datatype time'),
  }),
  // A typed literal, which may be relative and empty, as XSD allows (ADR 0009).
  xsd('anyURI', {
    legacyNames: [],
    parse: normalizeAndValidateIriReference,
    parseJson: stringOnly('must be a string lexical form for datatype anyURI'),
  }),
  xsd('dateTime', {
    legacyNames: ['dateTime'],
    parse: (lexicalForm, field) =>
      normalizeAndValidateDateTimeLiteral(trimXsdWhitespace(lexicalForm), field),
    parseJson: stringOnly('must be a string lexical form for datatype dateTime'),
  }),
  xsd('hexBinary', {
    legacyNames: ['hexBinary'],
    parse: parseHexBinary,
    parseJson: stringOnly('must be a string lexical form for datatype hexBinary'),
  }),
] as const;

/** A row of the registry, with its own names and the value its parse gives. */
export type LiteralRow = (typeof LITERAL_DATATYPES)[number];

/** IRIs, the legacy `uri`: absolute, and following the IRI grammar (ADR 0009). */
export const IRI_TERMS = {
  legacyNames: ['uri'] as const,
  parse(value: LiteralValue, field: string): string {
    if (typeof value !== 'string') {
      throw new InvalidValueError(`${field} must be a string for datatype uri`);
    }
    return normalizeAndValidateAbsoluteIri(value, field);
  },
} as const;

/** Language-tagged literals, with their tag in lower case; only the term styles take them. */
export const LANG_STRING_LITERALS = {
  prefixed: 'rdf:langString',
  iri: `${RDF_NAMESPACE}langString`,
} as const;

/**
 * The value of a literal of `datatype` as HD writes it: a lexical form, or in the legacy style a
 * JSON number or boolean. Every input style, the query filters, the legacy JSON shapes and the
 * validator's lookups parse a literal here (#140).
 */
export function parseLiteralValue(
  datatype: LiteralDatatype,
  value: LiteralValue,
  field: string,
): LiteralValue {
  return typeof value === 'string'
    ? datatype.parse(value, field)
    : datatype.parseJson(value, field);
}
