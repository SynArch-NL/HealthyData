import { BadRequestException } from '@nestjs/common';

import {
  isBooleanValueInput,
  isIntegerValueInput,
  isStringValueInput,
  isUriValueInput,
  type OneDbValueMapping,
  type SupportedPrimitiveValue,
  type ValueStorageInput,
} from './one-db-value.types';

const SHORT_TEXT_LIMIT = 256;
const POSTGRES_INT_MIN = -2147483648;
const POSTGRES_INT_MAX = 2147483647;

export const ONE_DB_VALUE_MAPPINGS = Object.freeze([
  { dataTypeId: 3, dataType: 'dtInt', tableName: 'dtInt' },
  { dataTypeId: 13, dataType: 'dtVarChar', tableName: 'dtVarChar' },
  { dataTypeId: 16, dataType: 'dtNVarCharMax', tableName: 'dtNVarCharMax' },
  { dataTypeId: 17, dataType: 'dtBit', tableName: 'dtBit' },
] satisfies readonly OneDbValueMapping[]);

const mappingsById = new Map(ONE_DB_VALUE_MAPPINGS.map((mapping) => [mapping.dataTypeId, mapping]));

export interface ResolvedValueWrite {
  mapping: OneDbValueMapping;
  rawValue: SupportedPrimitiveValue;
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
    validateInteger(input.value);

    return {
      mapping: requireMapping(3),
      rawValue: input.value,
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
      mapping: input.value.length <= SHORT_TEXT_LIMIT ? requireMapping(13) : requireMapping(16),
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

function validateInteger(value: number): void {
  if (!Number.isInteger(value)) {
    throw new BadRequestException('Integer values must be whole numbers');
  }

  if (value < POSTGRES_INT_MIN || value > POSTGRES_INT_MAX) {
    throw new BadRequestException('Integer values must fit in OneDB dtInt / PostgreSQL integer');
  }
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
