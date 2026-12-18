import { BadRequestException } from '@nestjs/common';

import {
  isCalendarDate,
  normalizeAndValidateDateTimeLiteral,
  looksLikeDateTimeLexicalForm,
} from '../../domain/lexical/date-time';
import {
  INT_MAX,
  INT_MIN,
  LONG_MAX,
  LONG_MIN,
  SHORT_MAX,
  SHORT_MIN,
} from '../../domain/lexical/integer-ranges';
import { normalizeAndValidateAbsoluteUri, looksLikeAbsoluteUri } from '../../domain/lexical/uri';
import type { TripleRawDatatype } from '../../infrastructure/onedb-triples/triple.types';
import {
  integerDigitCount,
  NUMERIC_MAX_INTEGER_DIGITS,
} from '../../infrastructure/onedb-values/one-db-value.mapping';

export function parsePrimitiveValue(
  type: TripleRawDatatype,
  rawValue: boolean | number | string,
  fieldName: string,
  source: 'body' | 'query',
): boolean | number | bigint | string {
  switch (type) {
    case 'boolean':
      return parseBooleanValue(rawValue, fieldName);
    case 'short':
      return parseShortValue(rawValue, fieldName);
    case 'int':
      return parseIntValue(rawValue, fieldName);
    case 'long':
      return parseLongValue(rawValue, fieldName);
    case 'integer':
      return parseIntegerValue(rawValue, fieldName, source);
    case 'decimal':
    case 'numeric':
      return parseDecimalValue(rawValue, fieldName);
    case 'double':
      return parseDoubleValue(rawValue, fieldName);
    case 'float':
      return parseFloatValue(rawValue, fieldName);
    case 'date':
      return parseDateValue(rawValue, fieldName);
    case 'time':
      return parseTimeValue(rawValue, fieldName);
    case 'dateTime':
      return parseDateTimeValue(rawValue, fieldName);
    case 'hexBinary':
      return parseHexBinaryValue(rawValue, fieldName);
    case 'string':
      if (typeof rawValue !== 'string') {
        throw new BadRequestException(`${fieldName} must be a string for datatype string`);
      }

      return rawValue;
    case 'uri':
      if (typeof rawValue !== 'string') {
        throw new BadRequestException(`${fieldName} must be a string for datatype uri`);
      }

      return normalizeAndValidateAbsoluteUri(rawValue, fieldName);
  }
}

export function parseBooleanLexicalForm(value: string, fieldName: string): boolean {
  const normalizedValue = value.trim();

  if (normalizedValue === 'true' || normalizedValue === '1') {
    return true;
  }

  if (normalizedValue === 'false' || normalizedValue === '0') {
    return false;
  }

  throw new BadRequestException(`${fieldName}.value must be a valid xsd:boolean lexical form`);
}

export function looksLikeBooleanToken(value: string): boolean {
  return value === 'true' || value === 'false';
}

export function looksLikeIntegerToken(value: string): boolean {
  return /^[+-]?\d+$/.test(value);
}

export function looksLikeDecimalToken(value: string): boolean {
  return (
    /^[+-]?(?:\d+\.\d+|\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
    /^[+-]?\d+[eE][+-]?\d+$/.test(value)
  );
}

export function looksLikeDateLexicalForm(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function looksLikeTimeLexicalForm(value: string): boolean {
  return /^\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value);
}

export { looksLikeAbsoluteUri, looksLikeDateTimeLexicalForm };

function parseBooleanValue(rawValue: boolean | number | string, fieldName: string): boolean {
  if (typeof rawValue === 'boolean') {
    return rawValue;
  }

  if (typeof rawValue === 'string') {
    const normalized = rawValue.trim().toLowerCase();

    if (normalized === 'true') {
      return true;
    }

    if (normalized === 'false') {
      return false;
    }
  }

  throw new BadRequestException(`${fieldName} must be a boolean-compatible value`);
}

function parseShortValue(rawValue: boolean | number | string, fieldName: string): number {
  return parseBoundedIntegerAsNumber(rawValue, fieldName, 'xsd:short', SHORT_MIN, SHORT_MAX);
}

function parseIntValue(rawValue: boolean | number | string, fieldName: string): number {
  return parseBoundedIntegerAsNumber(rawValue, fieldName, 'xsd:int', INT_MIN, INT_MAX);
}

function parseLongValue(rawValue: boolean | number | string, fieldName: string): string | number {
  const normalized = parseCanonicalIntegerString(rawValue, fieldName, 'xsd:long');
  const asBigInt = BigInt(normalized);

  if (asBigInt < LONG_MIN || asBigInt > LONG_MAX) {
    throw new BadRequestException(`${fieldName} must fit the xsd:long lexical range`);
  }

  const asNumber = Number(normalized);

  if (Number.isSafeInteger(asNumber)) {
    return asNumber;
  }

  return normalized;
}

function parseIntegerValue(
  rawValue: boolean | number | string,
  fieldName: string,
  source: 'body' | 'query',
): number | bigint | string {
  const normalized = parseCanonicalIntegerString(rawValue, fieldName, 'xsd:integer');
  const asNumber = Number(normalized);

  if (Number.isSafeInteger(asNumber)) {
    return asNumber;
  }

  if (source === 'query') {
    return normalized;
  }

  try {
    const asBigInt = BigInt(normalized);

    if (asBigInt >= LONG_MIN && asBigInt <= LONG_MAX) {
      return asBigInt;
    }
  } catch {
    // BigInt parsing already validated; keep string fallback.
  }

  return normalized;
}

function parseCanonicalIntegerString(
  rawValue: boolean | number | string,
  fieldName: string,
  datatype: string,
): string {
  if (typeof rawValue === 'number') {
    if (!Number.isInteger(rawValue)) {
      throw new BadRequestException(
        `${fieldName} must be an integer number for datatype ${datatype}`,
      );
    }

    if (!Number.isSafeInteger(rawValue)) {
      throw new BadRequestException(
        `${fieldName} must use a string lexical form for ${datatype} values outside the safe integer range`,
      );
    }

    return String(rawValue);
  }

  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be an integer-compatible value`);
  }

  const normalized = rawValue.trim();

  if (!looksLikeIntegerToken(normalized)) {
    throw new BadRequestException(`${fieldName} must be a whole-number string`);
  }

  // No integer type holds more digits than PostgreSQL's numeric, and `BigInt` takes seconds to parse a
  // token of the body's size, so a longer one is refused first (#178).
  if (integerDigitCount(normalized) > NUMERIC_MAX_INTEGER_DIGITS) {
    throw new BadRequestException(
      datatype === 'xsd:integer'
        ? `${datatype} values must have at most ${NUMERIC_MAX_INTEGER_DIGITS} digits, as PostgreSQL's numeric holds`
        : `${fieldName} must fit the ${datatype} lexical range`,
    );
  }

  return BigInt(normalized).toString();
}

function parseBoundedIntegerAsNumber(
  rawValue: boolean | number | string,
  fieldName: string,
  datatype: string,
  min: bigint,
  max: bigint,
): number {
  const normalized = BigInt(parseCanonicalIntegerString(rawValue, fieldName, datatype));

  if (normalized < min || normalized > max) {
    throw new BadRequestException(`${fieldName} must fit the ${datatype} lexical range`);
  }

  return Number(normalized);
}

function parseDecimalValue(
  rawValue: boolean | number | string,
  fieldName: string,
): string | number {
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) {
      throw new BadRequestException(`${fieldName} must be a finite number`);
    }

    return rawValue;
  }

  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a decimal-compatible value`);
  }

  const normalized = rawValue.trim();

  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) {
    throw new BadRequestException(`${fieldName} must be a valid xsd:decimal lexical form`);
  }

  return normalized;
}

function parseDoubleValue(rawValue: boolean | number | string, fieldName: string): number {
  return parseFiniteNumberValue(rawValue, fieldName, 'double');
}

function parseFloatValue(rawValue: boolean | number | string, fieldName: string): number {
  return parseFiniteNumberValue(rawValue, fieldName, 'float');
}

function parseFiniteNumberValue(
  rawValue: boolean | number | string,
  fieldName: string,
  datatype: 'float' | 'double',
): number {
  // A float is stored as a 32-bit value: a double beyond its range rounds to infinity (#182).
  const finite = (value: number) =>
    Number.isFinite(datatype === 'float' ? Math.fround(value) : value);

  if (typeof rawValue === 'number') {
    if (!finite(rawValue)) {
      throw new BadRequestException(`${fieldName} must be a finite ${datatype} value`);
    }

    return rawValue;
  }

  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a ${datatype}-compatible value`);
  }

  const normalized = rawValue.trim();

  if (normalized.length === 0) {
    throw new BadRequestException(`${fieldName} must not be empty`);
  }

  const parsed = Number(normalized);

  if (!finite(parsed)) {
    throw new BadRequestException(`${fieldName} must be a finite ${datatype} lexical form`);
  }

  return parsed;
}

function parseDateValue(rawValue: boolean | number | string, fieldName: string): string {
  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string lexical form for datatype date`);
  }

  const normalizedValue = rawValue.trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedValue)) {
    throw new BadRequestException(`${fieldName} must use the lexical form YYYY-MM-DD`);
  }

  const [yearToken, monthToken, dayToken] = normalizedValue.split('-');
  const year = Number.parseInt(yearToken ?? '', 10);
  const month = Number.parseInt(monthToken ?? '', 10);
  const day = Number.parseInt(dayToken ?? '', 10);
  if (!isCalendarDate(year, month, day)) {
    throw new BadRequestException(`${fieldName} must be a valid xsd:date lexical form`);
  }

  return normalizedValue;
}

function parseTimeValue(rawValue: boolean | number | string, fieldName: string): string {
  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string lexical form for datatype time`);
  }

  const normalizedValue = rawValue.trim();

  if (!looksLikeTimeLexicalForm(normalizedValue)) {
    throw new BadRequestException(
      `${fieldName} must use the lexical form HH:MM:SS or HH:MM:SS.ssssss`,
    );
  }

  const [hoursToken, minutesToken, secondsToken] = normalizedValue.split(':');
  const hours = Number.parseInt(hoursToken ?? '', 10);
  const minutes = Number.parseInt(minutesToken ?? '', 10);
  const [secondsPart] = (secondsToken ?? '').split('.');
  const seconds = Number.parseInt(secondsPart ?? '', 10);

  if (hours > 23 || minutes > 59 || seconds > 59) {
    throw new BadRequestException(`${fieldName} must be a valid xsd:time lexical form`);
  }

  return normalizedValue;
}

function parseDateTimeValue(rawValue: boolean | number | string, fieldName: string): string {
  if (typeof rawValue !== 'string') {
    throw new BadRequestException(
      `${fieldName} must be a string lexical form for datatype dateTime`,
    );
  }

  return normalizeAndValidateDateTimeLiteral(rawValue, fieldName);
}

function parseHexBinaryValue(rawValue: boolean | number | string, fieldName: string): string {
  if (typeof rawValue !== 'string') {
    throw new BadRequestException(
      `${fieldName} must be a string lexical form for datatype hexBinary`,
    );
  }

  const normalizedValue = rawValue.trim();

  if (!/^(?:[0-9A-Fa-f]{2})*$/.test(normalizedValue)) {
    throw new BadRequestException(
      `${fieldName} must contain an even number of hexadecimal digits for datatype hexBinary`,
    );
  }

  return normalizedValue.toUpperCase();
}
