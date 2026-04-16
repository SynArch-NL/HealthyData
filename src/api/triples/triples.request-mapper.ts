import { BadRequestException } from '@nestjs/common';

import type {
  TripleCreateInput,
  TripleFilterInput,
  TripleRawDatatype,
  TripleValueInput,
} from '../../infrastructure/onedb-triples/triple.types';
import { TRIPLE_DEFAULT_LIMIT, TRIPLE_DEFAULT_OFFSET } from '../../infrastructure/onedb-triples/triple.types';
import { defaultRdfSemanticsForDatatype, parsePrimitiveValue, parseTripleBodyComponent } from './triple-rdf-term';
import { CreateTripleDto, TripleQueryDto } from './triples.contracts';

export function toCreateTripleInput(dto: CreateTripleDto): TripleCreateInput {
  return {
    subject: parseTripleBodyComponent(dto.subject, 'subject'),
    predicate: parseTripleBodyComponent(dto.predicate, 'predicate'),
    object: parseTripleBodyComponent(dto.object, 'object'),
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
    includeMetadata: resolveIncludeMetadata(dto.includeMetadata as boolean | string | undefined),
    limit: dto.limit ?? TRIPLE_DEFAULT_LIMIT,
    offset: dto.offset ?? TRIPLE_DEFAULT_OFFSET,
  };
}

function resolveIncludeMetadata(value: boolean | string | undefined): boolean {
  if (value === undefined) {
    return true;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  const normalizedValue = value.trim().toLowerCase();

  if (normalizedValue === 'false') {
    return false;
  }

  if (normalizedValue === 'true') {
    return true;
  }

  return true;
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
    ...defaultRdfSemanticsForDatatype(type),
  };
}
