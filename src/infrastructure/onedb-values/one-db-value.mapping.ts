import { BadRequestException } from '@nestjs/common';

import { isCalendarDate, normalizeDateTimeForOneDbStorage } from '../../domain/lexical/date-time';
import {
  INT_MAX,
  INT_MIN,
  LONG_MAX,
  LONG_MIN,
  SHORT_MAX,
  SHORT_MIN,
} from '../../domain/lexical/integer-ranges';
import { normalizeAndValidateAbsoluteUri } from '../../domain/lexical/uri';
import { normalizeLanguageTag } from '../../domain/rdf/rdf-language-tag';
import {
  isBooleanValueInput,
  isDateTimeValueInput,
  isDateValueInput,
  isDecimalValueInput,
  isDoubleValueInput,
  isFloatValueInput,
  isHexBinaryValueInput,
  isIntegerValueInput,
  isIntValueInput,
  isLangStringValueInput,
  isLongValueInput,
  isNumericValueInput,
  isShortValueInput,
  isStringValueInput,
  isTimeValueInput,
  isTypedLiteralValueInput,
  isUriValueInput,
  type OneDbValueMapping,
  type OneDbWriteValue,
  type ValueStorageInput,
} from './one-db-value.types';

export const ONE_DB_VALUE_MAPPINGS = Object.freeze([
  { dataTypeId: 1, dataType: 'dtShort', tableName: 'dtShort' },
  { dataTypeId: 2, dataType: 'dtInt', tableName: 'dtInt' },
  { dataTypeId: 3, dataType: 'dtLong', tableName: 'dtLong' },
  { dataTypeId: 4, dataType: 'dtDecimal', tableName: 'dtDecimal' },
  { dataTypeId: 5, dataType: 'dtInteger', tableName: 'dtInteger' },
  { dataTypeId: 6, dataType: 'dtFloat', tableName: 'dtFloat' },
  { dataTypeId: 7, dataType: 'dtDouble', tableName: 'dtDouble' },
  { dataTypeId: 8, dataType: 'dtDate', tableName: 'dtDate' },
  { dataTypeId: 9, dataType: 'dtTime', tableName: 'dtTime' },
  { dataTypeId: 10, dataType: 'dtDateTime', tableName: 'dtDateTime' },
  { dataTypeId: 11, dataType: 'dtString', tableName: 'dtString' },
  { dataTypeId: 12, dataType: 'dtBoolean', tableName: 'dtBoolean' },
  { dataTypeId: 13, dataType: 'dtBinary', tableName: 'dtBinary' },
  // One table per RDF term kind (ADR 0002): IRIs apart from strings, and literals of a datatype
  // without a table of its own with their datatype IRI from literalDatatypes.
  { dataTypeId: 14, dataType: 'dtIri', tableName: 'dtIri' },
  {
    dataTypeId: 15,
    dataType: 'dtTypedLiteral',
    tableName: 'dtTypedLiteral',
    qualifier: { column: 'datatypeId', lookupTable: 'literalDatatypes', field: 'datatype' },
  },
  {
    dataTypeId: 16,
    dataType: 'dtLangString',
    tableName: 'dtLangString',
    qualifier: { column: 'languageTagId', lookupTable: 'languageTags', field: 'language' },
  },
] satisfies readonly OneDbValueMapping[]);

const mappingsById = new Map(ONE_DB_VALUE_MAPPINGS.map((mapping) => [mapping.dataTypeId, mapping]));

export interface ResolvedValueWrite {
  mapping: OneDbValueMapping;
  rawValue: OneDbWriteValue;
  /** The value of the mapping's qualifier column, such as the datatype IRI of a typed literal. */
  qualifier?: string;
}

export function getOneDbValueMappingByDataTypeId(
  dataTypeId: number,
): OneDbValueMapping | undefined {
  return mappingsById.get(dataTypeId);
}

export function resolveOneDbWriteMapping(input: ValueStorageInput): ResolvedValueWrite {
  if (isBooleanValueInput(input)) {
    return {
      mapping: requireMapping(12),
      rawValue: input.value,
    };
  }

  if (isShortValueInput(input)) {
    return {
      mapping: requireMapping(1),
      rawValue: normalizeBoundedIntegerNumber(input.value, SHORT_MIN, SHORT_MAX, 'xsd:short'),
    };
  }

  if (isIntValueInput(input)) {
    return {
      mapping: requireMapping(2),
      rawValue: normalizeBoundedIntegerNumber(input.value, INT_MIN, INT_MAX, 'xsd:int'),
    };
  }

  if (isLongValueInput(input)) {
    return {
      mapping: requireMapping(3),
      rawValue: normalizeBoundedIntegerString(input.value, LONG_MIN, LONG_MAX, 'xsd:long'),
    };
  }

  if (isIntegerValueInput(input)) {
    return {
      mapping: requireMapping(5),
      rawValue: normalizeCanonicalIntegerValue(input.value, 'xsd:integer'),
    };
  }

  if (isDecimalValueInput(input) || isNumericValueInput(input)) {
    return {
      mapping: requireMapping(4),
      rawValue: normalizeDecimalStorageValue(input.value),
    };
  }

  if (isDoubleValueInput(input)) {
    return {
      mapping: requireMapping(7),
      rawValue: normalizeFloatingPointValue(input.value, 'xsd:double'),
    };
  }

  if (isFloatValueInput(input)) {
    // A double beyond the float range rounds to infinity, which HD does not store (#182).
    const rawValue = Math.fround(normalizeFloatingPointValue(input.value, 'xsd:float'));
    if (!Number.isFinite(rawValue)) {
      throw new BadRequestException('xsd:float values must be finite numeric literals');
    }

    return {
      mapping: requireMapping(6),
      rawValue,
    };
  }

  if (isDateValueInput(input)) {
    return {
      mapping: requireMapping(8),
      rawValue: normalizeDateStorageValue(input.value),
    };
  }

  if (isTimeValueInput(input)) {
    return {
      mapping: requireMapping(9),
      rawValue: normalizeTimeStorageValue(input.value),
    };
  }

  if (isDateTimeValueInput(input)) {
    return {
      mapping: requireMapping(10),
      rawValue: normalizeDateTimeForOneDbStorage(input.value, 'xsd:dateTime values'),
    };
  }

  if (isHexBinaryValueInput(input)) {
    return {
      mapping: requireMapping(13),
      rawValue: normalizeHexBinaryStorageValue(input.value),
    };
  }

  if (isUriValueInput(input)) {
    return {
      mapping: requireMapping(14),
      rawValue: normalizeAndValidateAbsoluteUri(input.value, 'URI values'),
    };
  }

  if (isTypedLiteralValueInput(input)) {
    return {
      mapping: requireMapping(15),
      rawValue: input.value,
      qualifier: normalizeAndValidateAbsoluteUri(input.datatype, 'literal datatypes'),
    };
  }

  if (isLangStringValueInput(input)) {
    const language = normalizeLanguageTag(input.language);

    if (language === undefined) {
      throw new BadRequestException(
        `language ${JSON.stringify(input.language)} is not a well-formed BCP 47 language tag`,
      );
    }

    return {
      mapping: requireMapping(16),
      rawValue: input.value,
      qualifier: language,
    };
  }

  if (isStringValueInput(input)) {
    return {
      mapping: requireMapping(11),
      rawValue: input.value,
    };
  }

  throw new BadRequestException('Unsupported value input');
}

function requireMapping(dataTypeId: number): OneDbValueMapping {
  const mapping = getOneDbValueMappingByDataTypeId(dataTypeId);

  if (!mapping) {
    throw new Error(`Missing OneDB mapping for dataTypeId ${dataTypeId}`);
  }

  return mapping;
}

/**
 * The digits that PostgreSQL's unconstrained `numeric` holds before the decimal point and after it.
 * The canonical value is checked, so leading and trailing zeros do not count; a value beyond the limits
 * would fail in PostgreSQL (SQLSTATE 22003), after a dry run had accepted it (#178).
 */
export const NUMERIC_MAX_INTEGER_DIGITS = 131072;
const NUMERIC_MAX_FRACTION_DIGITS = 16383;

/**
 * The digits of a whole-number token without its sign and leading zeros. Counted before `BigInt`, whose
 * parse of a token of the body's size takes seconds, so a value beyond the limit costs no more than its
 * length (#178).
 */
export function integerDigitCount(token: string): number {
  let start = token.startsWith('+') || token.startsWith('-') ? 1 : 0;
  while (start < token.length - 1 && token.charCodeAt(start) === 48) start++;
  return token.length - start;
}

function normalizeCanonicalIntegerValue(value: string | number | bigint, datatype: string): string {
  const normalized = normalizeIntegerToken(value, datatype);

  if (integerDigitCount(normalized) > NUMERIC_MAX_INTEGER_DIGITS) {
    throw new BadRequestException(
      `${datatype} values must have at most ${NUMERIC_MAX_INTEGER_DIGITS} digits, as PostgreSQL's numeric holds`,
    );
  }

  return BigInt(normalized).toString();
}

function normalizeBoundedIntegerNumber(
  value: string | number | bigint,
  min: bigint,
  max: bigint,
  datatype: string,
): number {
  const normalized = BigInt(normalizeIntegerToken(value, datatype));

  validateBoundedIntegerRange(normalized, min, max, datatype);

  return Number(normalized);
}

function normalizeBoundedIntegerString(
  value: string | number | bigint,
  min: bigint,
  max: bigint,
  datatype: string,
): string {
  const normalized = BigInt(normalizeIntegerToken(value, datatype));

  validateBoundedIntegerRange(normalized, min, max, datatype);

  return normalized.toString();
}

function normalizeIntegerToken(value: string | number | bigint, datatype: string): string {
  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new BadRequestException(
        `${datatype} number inputs must be safe integers; use a string lexical form for larger values`,
      );
    }

    return String(value);
  }

  const normalized = value.trim();

  if (!/^[+-]?\d+$/.test(normalized)) {
    throw new BadRequestException(`${datatype} values must be whole-number lexical forms`);
  }

  return normalized;
}

function validateBoundedIntegerRange(
  value: bigint,
  min: bigint,
  max: bigint,
  datatype: string,
): void {
  if (value < min || value > max) {
    throw new BadRequestException(
      `${datatype} values must fit the current OneDB PostgreSQL column range`,
    );
  }
}

function normalizeDecimalStorageValue(value: string | number | bigint): string {
  let normalizedValue: string;

  if (typeof value === 'bigint') {
    normalizedValue = value.toString();
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new BadRequestException('xsd:decimal values must be finite numeric literals');
    }

    normalizedValue = String(value);
  } else {
    normalizedValue = value.trim();
  }

  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalizedValue)) {
    throw new BadRequestException(
      'xsd:decimal values must use a plain decimal lexical form without exponent notation',
    );
  }

  const canonical = canonicalizeDecimalString(normalizedValue);
  const [integerPart = '', fractionPart = ''] = canonical.replace(/^-/, '').split('.');

  if (
    integerPart.length > NUMERIC_MAX_INTEGER_DIGITS ||
    fractionPart.length > NUMERIC_MAX_FRACTION_DIGITS
  ) {
    throw new BadRequestException(
      `xsd:decimal values must have at most ${NUMERIC_MAX_INTEGER_DIGITS} digits before the decimal point and ${NUMERIC_MAX_FRACTION_DIGITS} after it, as PostgreSQL's numeric holds`,
    );
  }

  return canonical;
}

function canonicalizeDecimalString(value: string): string {
  const isNegative = value.startsWith('-');
  const unsignedValue = value.startsWith('+') || value.startsWith('-') ? value.slice(1) : value;
  const [integerPartRaw, fractionalPartRaw] = unsignedValue.split('.');
  const integerPart = (integerPartRaw ?? '0').replace(/^0+(?=\d)/, '') || '0';
  const fractionalPart = withoutTrailingZeros(fractionalPartRaw ?? '');
  const isZero = integerPart === '0' && fractionalPart.length === 0;
  const sign = isNegative && !isZero ? '-' : '';

  if (fractionalPart.length === 0) {
    return `${sign}${integerPart}`;
  }

  return `${sign}${integerPart}.${fractionalPart}`;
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

function normalizeFloatingPointValue(
  value: string | number,
  datatype: 'xsd:double' | 'xsd:float',
): number {
  let normalizedValue: number;

  if (typeof value === 'number') {
    normalizedValue = value;
  } else {
    const trimmedValue = value.trim();

    if (trimmedValue.length === 0) {
      throw new BadRequestException(`${datatype} values must not be empty`);
    }

    normalizedValue = Number(trimmedValue);
  }

  if (!Number.isFinite(normalizedValue)) {
    throw new BadRequestException(`${datatype} values must be finite numeric literals`);
  }

  return normalizedValue;
}

function normalizeDateStorageValue(value: string): string {
  const normalizedValue = value.trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedValue)) {
    throw new BadRequestException('xsd:date values must use the lexical form YYYY-MM-DD');
  }

  const [yearToken, monthToken, dayToken] = normalizedValue.split('-');
  const year = Number.parseInt(yearToken ?? '', 10);
  const month = Number.parseInt(monthToken ?? '', 10);
  const day = Number.parseInt(dayToken ?? '', 10);
  if (!isCalendarDate(year, month, day)) {
    throw new BadRequestException('xsd:date values must be valid calendar dates');
  }

  return normalizedValue;
}

function normalizeTimeStorageValue(value: string): string {
  const normalizedValue = value.trim();

  if (!/^\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(normalizedValue)) {
    throw new BadRequestException(
      'xsd:time values must use the lexical form HH:MM:SS or HH:MM:SS.ssssss',
    );
  }

  const [hoursToken, minutesToken, secondsToken] = normalizedValue.split(':');
  const hours = Number.parseInt(hoursToken ?? '', 10);
  const minutes = Number.parseInt(minutesToken ?? '', 10);
  const [secondsPart] = (secondsToken ?? '').split('.');
  const seconds = Number.parseInt(secondsPart ?? '', 10);

  if (hours > 23 || minutes > 59 || seconds > 59) {
    throw new BadRequestException(
      'xsd:time values must represent valid clock times without timezone',
    );
  }

  // The canonical form, as PostgreSQL writes a time back: no trailing zeros in the fraction, and no
  // fraction of zero. Two spellings of one time are then one value before the database sees them.
  return normalizedValue.replace(/\.(\d*?)0+$/, (_, digits: string) =>
    digits ? `.${digits}` : '',
  );
}

function normalizeHexBinaryStorageValue(value: string): Buffer {
  const normalizedValue = value.trim();

  if (!/^(?:[0-9A-Fa-f]{2})*$/.test(normalizedValue)) {
    throw new BadRequestException(
      'xsd:hexBinary values must contain an even number of hexadecimal digits',
    );
  }

  return Buffer.from(normalizedValue, 'hex');
}
