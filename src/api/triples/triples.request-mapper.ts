import { BadRequestException } from '@nestjs/common';

import type {
  TripleCreateInput,
  TripleFilterInput,
  TripleRawDatatype,
  TripleValueInput,
} from '../../infrastructure/onedb-triples/triple.types';
import { TRIPLE_DEFAULT_LIMIT, TRIPLE_DEFAULT_OFFSET } from '../../infrastructure/onedb-triples/triple.types';
import { CreateTripleDto, TripleQueryDto, type TripleComponentDto } from './triples.contracts';

export function toCreateTripleInput(dto: CreateTripleDto): TripleCreateInput {
  return {
    subject: toTripleValueInput(dto.subject, 'subject'),
    predicate: toTripleValueInput(dto.predicate, 'predicate'),
    object: toTripleValueInput(dto.object, 'object'),
  };
}

export function toTripleFilterInput(dto: TripleQueryDto): TripleFilterInput {
  const subject = toOptionalQueryValueInput(dto.subjectType, dto.subjectValue, 'subject');
  const predicate = toOptionalQueryValueInput(dto.predicateType, dto.predicateValue, 'predicate');
  const object = toOptionalQueryValueInput(dto.objectType, dto.objectValue, 'object');

  return {
    ...(dto.tripleId ? { tripleId: dto.tripleId } : {}),
    ...(dto.subjectId ? { subjectValueListId: dto.subjectId } : {}),
    ...(dto.predicateId ? { predicateValueListId: dto.predicateId } : {}),
    ...(dto.objectId ? { objectValueListId: dto.objectId } : {}),
    ...(subject ? { subject } : {}),
    ...(predicate ? { predicate } : {}),
    ...(object ? { object } : {}),
    limit: dto.limit ?? TRIPLE_DEFAULT_LIMIT,
    offset: dto.offset ?? TRIPLE_DEFAULT_OFFSET,
  };
}

function toOptionalQueryValueInput(
  type: TripleRawDatatype | undefined,
  value: string | undefined,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput | undefined {
  if (type === undefined && value === undefined) {
    return undefined;
  }

  if (type === undefined || value === undefined) {
    throw new BadRequestException(
      `${fieldName}Type and ${fieldName}Value must be provided together for semantic filtering`,
    );
  }

  return {
    type,
    value: parsePrimitiveValue(type, value, `${fieldName}Value`, 'query'),
  };
}

function toTripleValueInput(
  dto: TripleComponentDto,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  return {
    type: dto.type,
    value: parsePrimitiveValue(dto.type, dto.value, fieldName, 'body'),
  };
}

function parsePrimitiveValue(
  type: TripleRawDatatype,
  rawValue: boolean | number | string,
  fieldName: string,
  source: 'body' | 'query',
): boolean | number | bigint | string {
  switch (type) {
    case 'boolean':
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
    case 'integer':
      return parseIntegerValue(rawValue, fieldName, source);
    case 'numeric':
      return parseNumericValue(rawValue, fieldName);
    case 'string':
    case 'uri':
      if (typeof rawValue !== 'string') {
        throw new BadRequestException(`${fieldName} must be a string for datatype ${type}`);
      }

      return rawValue;
  }
}

function parseIntegerValue(
  rawValue: boolean | number | string,
  fieldName: string,
  source: 'body' | 'query',
): number | bigint {
  if (typeof rawValue === 'number') {
    if (!Number.isInteger(rawValue)) {
      throw new BadRequestException(`${fieldName} must be an integer number`);
    }

    return rawValue;
  }

  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be an integer-compatible value`);
  }

  const normalized = rawValue.trim();

  if (!/^-?\d+$/.test(normalized)) {
    throw new BadRequestException(`${fieldName} must be a whole-number string`);
  }

  const asBigInt = BigInt(normalized);

  if (source === 'query') {
    return asBigInt;
  }

  const asNumber = Number(normalized);

  if (Number.isSafeInteger(asNumber)) {
    return asNumber;
  }

  return asBigInt;
}

function parseNumericValue(rawValue: boolean | number | string, fieldName: string): string | number {
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) {
      throw new BadRequestException(`${fieldName} must be a finite number`);
    }

    return rawValue;
  }

  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a numeric-compatible value`);
  }

  const normalized = rawValue.trim();

  if (normalized.length === 0) {
    throw new BadRequestException(`${fieldName} must not be empty`);
  }

  return normalized;
}
