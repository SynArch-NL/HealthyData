import { BadRequestException } from '@nestjs/common';

import {
  isBooleanValueInput,
  isDateValueInput,
  isDateTimeValueInput,
  isDoubleValueInput,
  isFloatValueInput,
  isHexBinaryValueInput,
  isIntegerValueInput,
  isNumericValueInput,
  isStringValueInput,
  isUriValueInput,
  type OneDbValueMapping,
  type OneDbWriteValue,
  type SupportedPrimitiveValue,
  type ValueStorageInput,
} from './one-db-value.types';

const SHORT_TEXT_LIMIT = 256;
const FIXED_TEXT_LENGTH = 10;
const NUMERIC_PRECISION = 18;
const TINYINT_MIN = 0n;
const TINYINT_MAX = 255n;
const SMALLINT_MIN = -32768n;
const SMALLINT_MAX = 32767n;
const INT_MIN = -2147483648n;
const INT_MAX = 2147483647n;
const BIGINT_MIN = -9223372036854775808n;
const BIGINT_MAX = 9223372036854775807n;

export const ONE_DB_VALUE_MAPPINGS = Object.freeze([
  { dataTypeId: 1, dataType: 'dtTinyInt', tableName: 'dtTinyInt' },
  { dataTypeId: 2, dataType: 'dtSmallInt', tableName: 'dtSmallInt' },
  { dataTypeId: 3, dataType: 'dtInt', tableName: 'dtInt' },
  { dataTypeId: 4, dataType: 'dtBigInt', tableName: 'dtBigInt' },
  { dataTypeId: 6, dataType: 'dtNumeric', tableName: 'dtNumeric' },
  { dataTypeId: 7, dataType: 'dtFloat', tableName: 'dtFloat' },
  { dataTypeId: 8, dataType: 'dtReal', tableName: 'dtReal' },
  { dataTypeId: 9, dataType: 'dtDate', tableName: 'dtDate' },
  { dataTypeId: 10, dataType: 'dtDateTime', tableName: 'dtDateTime' },
  { dataTypeId: 12, dataType: 'dtChar', tableName: 'dtChar' },
  { dataTypeId: 13, dataType: 'dtVarChar', tableName: 'dtVarChar' },
  { dataTypeId: 14, dataType: 'dtNChar', tableName: 'dtNChar' },
  { dataTypeId: 15, dataType: 'dtNVarChar', tableName: 'dtNVarChar' },
  { dataTypeId: 16, dataType: 'dtNVarCharMax', tableName: 'dtNVarCharMax' },
  { dataTypeId: 17, dataType: 'dtBit', tableName: 'dtBit' },
  { dataTypeId: 18, dataType: 'dtBinary', tableName: 'dtBinary' },
] satisfies readonly OneDbValueMapping[]);

const mappingsById = new Map(ONE_DB_VALUE_MAPPINGS.map((mapping) => [mapping.dataTypeId, mapping]));

export interface ResolvedValueWrite {
  mapping: OneDbValueMapping;
  rawValue: OneDbWriteValue;
}

export function getOneDbValueMappingByDataTypeId(dataTypeId: number): OneDbValueMapping | undefined {
  return mappingsById.get(dataTypeId);
}

export function resolveOneDbWriteMapping(input: ValueStorageInput): ResolvedValueWrite {
  if (isBooleanValueInput(input)) {
    return {
      mapping: requireMapping(17),
      rawValue: input.value,
    };
  }

  if (isIntegerValueInput(input)) {
    const integerValue = normalizeIntegerValue(input.value);

    return {
      mapping: resolveIntegerMapping(integerValue),
      rawValue: normalizeIntegerWriteValue(integerValue),
    };
  }

  if (isNumericValueInput(input)) {
    return {
      mapping: requireMapping(6),
      rawValue: normalizeFixedPrecisionNumericValue(input.value),
    };
  }

  if (isDoubleValueInput(input)) {
    return {
      mapping: requireMapping(7),
      rawValue: normalizeFloatingPointValue(input.value, 'xsd:double'),
    };
  }

  if (isFloatValueInput(input)) {
    return {
      mapping: requireMapping(8),
      rawValue: Math.fround(normalizeFloatingPointValue(input.value, 'xsd:float')),
    };
  }

  if (isDateValueInput(input)) {
    return {
      mapping: requireMapping(9),
      rawValue: normalizeDateStorageValue(input.value),
    };
  }

  if (isDateTimeValueInput(input)) {
    return {
      mapping: requireMapping(10),
      rawValue: normalizeDateTimeStorageValue(input.value),
    };
  }

  if (isHexBinaryValueInput(input)) {
    return {
      mapping: requireMapping(18),
      rawValue: normalizeHexBinaryStorageValue(input.value),
    };
  }

  if (isUriValueInput(input)) {
    validateUri(input.value);

    return {
      mapping: requireMapping(13),
      rawValue: input.value,
    };
  }

  if (isStringValueInput(input)) {
    return {
      mapping: resolveStringMapping(input.value),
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

function normalizeIntegerValue(value: number | bigint): bigint {
  if (typeof value === 'bigint') {
    validateIntegerRange(value);

    return value;
  }

  if (!Number.isSafeInteger(value)) {
    throw new BadRequestException(
      'Integer number inputs must be safe integers; use bigint input for larger whole numbers',
    );
  }

  const normalizedValue = BigInt(value);

  validateIntegerRange(normalizedValue);

  return normalizedValue;
}

function resolveIntegerMapping(value: bigint): OneDbValueMapping {
  if (value >= TINYINT_MIN && value <= TINYINT_MAX) {
    return requireMapping(1);
  }

  if (value >= SMALLINT_MIN && value <= SMALLINT_MAX) {
    return requireMapping(2);
  }

  if (value >= INT_MIN && value <= INT_MAX) {
    return requireMapping(3);
  }

  return requireMapping(4);
}

function normalizeIntegerWriteValue(value: bigint): string | number {
  if (value >= SMALLINT_MIN && value <= INT_MAX) {
    return Number(value);
  }

  return value.toString();
}

function validateIntegerRange(value: bigint): void {
  if (value < BIGINT_MIN || value > BIGINT_MAX) {
    throw new BadRequestException('Integer values must fit in OneDB dtBigInt / PostgreSQL bigint');
  }
}

function normalizeFixedPrecisionNumericValue(
  value: string | number | bigint,
): string {
  let normalizedValue: string;

  if (typeof value === 'bigint') {
    normalizedValue = value.toString();
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new BadRequestException(
        'dtNumeric number inputs must be safe whole numbers; use string or bigint for larger values',
      );
    }

    normalizedValue = String(value);
  } else {
    normalizedValue = value.trim();
  }

  validateFixedPrecisionNumericValue(normalizedValue);

  return normalizedValue;
}

function validateFixedPrecisionNumericValue(value: string): void {
  if (value.length === 0) {
    throw new BadRequestException('dtNumeric values must not be empty');
  }

  if (!/^-?\d+$/.test(value)) {
    throw new BadRequestException(
      'dtNumeric values must fit the current OneDB schema: numeric(18,0) whole numbers only',
    );
  }

  const digitsOnly = value.startsWith('-') ? value.slice(1) : value;

  if (digitsOnly.length > NUMERIC_PRECISION) {
    throw new BadRequestException(
      'dtNumeric values must fit the current OneDB schema precision: at most 18 digits',
    );
  }
}

function normalizeFloatingPointValue(value: string | number, datatype: 'xsd:double' | 'xsd:float'): number {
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
  const parsedDate = new Date(Date.UTC(year, month - 1, day));

  if (
    Number.isNaN(parsedDate.getTime()) ||
    parsedDate.getUTCFullYear() !== year ||
    parsedDate.getUTCMonth() + 1 !== month ||
    parsedDate.getUTCDate() !== day
  ) {
    throw new BadRequestException('xsd:date values must be valid calendar dates');
  }

  return normalizedValue;
}

function normalizeDateTimeStorageValue(value: string): string {
  const normalizedValue = value.trim();

  if (normalizedValue.length === 0) {
    throw new BadRequestException('xsd:dateTime values must not be empty');
  }

  if (!/(?:Z|[+\-]\d{2}:\d{2})$/i.test(normalizedValue)) {
    throw new BadRequestException(
      'xsd:dateTime values must include an explicit timezone offset or Z so they can be normalized safely',
    );
  }

  const parsedDate = new Date(normalizedValue);

  if (Number.isNaN(parsedDate.getTime())) {
    throw new BadRequestException('xsd:dateTime values must be valid ISO 8601 date-time literals');
  }

  return formatUtcTimestampWithoutTimezone(parsedDate);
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

function resolveStringMapping(value: string): OneDbValueMapping {
  if (value.length > SHORT_TEXT_LIMIT) {
    return requireMapping(16);
  }

  const isAscii = isAsciiText(value);

  if (value.length === FIXED_TEXT_LENGTH) {
    return isAscii ? requireMapping(12) : requireMapping(14);
  }

  return isAscii ? requireMapping(13) : requireMapping(15);
}

function isAsciiText(value: string): boolean {
  for (const character of value) {
    if (character.charCodeAt(0) > 0x7f) {
      return false;
    }
  }

  return true;
}

function validateUri(value: string): void {
  if (value.length === 0) {
    throw new BadRequestException('URI values must not be empty');
  }

  if (value.length > SHORT_TEXT_LIMIT) {
    throw new BadRequestException('URI values must fit in OneDB dtVarChar (max 256 chars)');
  }

  try {
    // URIs are stored as plain text in OneDB, but the API still validates shape here.
    new URL(value);
  } catch {
    throw new BadRequestException('URI values must be valid absolute URIs');
  }
}

function formatUtcTimestampWithoutTimezone(value: Date): string {
  const year = String(value.getUTCFullYear()).padStart(4, '0');
  const month = String(value.getUTCMonth() + 1).padStart(2, '0');
  const day = String(value.getUTCDate()).padStart(2, '0');
  const hours = String(value.getUTCHours()).padStart(2, '0');
  const minutes = String(value.getUTCMinutes()).padStart(2, '0');
  const seconds = String(value.getUTCSeconds()).padStart(2, '0');
  const milliseconds = String(value.getUTCMilliseconds()).padStart(3, '0');

  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}.${milliseconds}`;
}
