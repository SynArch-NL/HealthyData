import { BadRequestException } from '@nestjs/common';

import { parseTripleBodyComponent } from '../triples/triple-rdf-term';
import type { ShapeDefinition } from '../../validation/shacl/shape-definition';
import { ValidateSubjectAgainstShapeDto } from './validation.contracts';

export function toShapeDefinition(dto: ValidateSubjectAgainstShapeDto['shape']): ShapeDefinition {
  return {
    id: dto.id,
    targetClass: dto.targetClass,
    properties: dto.properties.map((property) => toShapePropertyDefinition(property)),
    ...(dto.source ? { source: dto.source } : {}),
    ...(dto.description ? { description: dto.description } : {}),
  };
}

function toShapePropertyDefinition(
  property: ValidateSubjectAgainstShapeDto['shape']['properties'][number],
): ShapeDefinition['properties'][number] {
  assertValidCountRange(property);

  return {
    path: property.path,
    ...(property.class ? { class: property.class } : {}),
    ...(property.datatype ? { datatype: property.datatype } : {}),
    ...(property.nodeKind ? { nodeKind: property.nodeKind } : {}),
    ...(property.in && property.in.length > 0 ? { in: property.in.map(toAllowedValueDefinition) } : {}),
    ...(property.minCount !== undefined ? { minCount: property.minCount } : {}),
    ...(property.maxCount !== undefined ? { maxCount: property.maxCount } : {}),
  };
}

function assertValidCountRange(
  property: ValidateSubjectAgainstShapeDto['shape']['properties'][number],
): void {
  if (
    property.minCount !== undefined &&
    property.maxCount !== undefined &&
    property.minCount > property.maxCount
  ) {
    throw new BadRequestException(
      `shape property ${property.path} has minCount ${property.minCount} greater than maxCount ${property.maxCount}`,
    );
  }
}

function toAllowedValueDefinition(
  dto: NonNullable<ValidateSubjectAgainstShapeDto['shape']['properties'][number]['in']>[number],
): NonNullable<ShapeDefinition['properties'][number]['in']>[number] {
  try {
    const parsed = parseTripleBodyComponent(
      {
        ...(dto.type ? { type: dto.type } : {}),
        ...(dto.value !== undefined ? { value: dto.value } : {}),
        ...(dto.term ? { term: dto.term } : {}),
        ...(dto.termType ? { termType: dto.termType } : {}),
        ...(dto.datatype ? { datatype: dto.datatype } : {}),
        ...(dto.language !== undefined ? { language: dto.language } : {}),
      },
      'object',
    );

    return {
      rdfTermType: parsed.rdfTermType,
      rawValue: normalizeAllowedValueRawValue(parsed.type, parsed.value),
      ...(parsed.rdfDatatype ? { rdfDatatype: parsed.rdfDatatype } : {}),
      ...(parsed.language !== undefined ? { language: parsed.language } : {}),
    };
  } catch (error: unknown) {
    // Only the parser's refusal of the input is the client's error; anything else is HD's, and the
    // exception filter answers it with 500 and without its text (#174).
    if (error instanceof BadRequestException) {
      throw new BadRequestException(error.message.replaceAll('object', 'shape property in-value'));
    }

    throw error;
  }
}

function normalizeAllowedValueRawValue(
  type: 'boolean' | 'short' | 'int' | 'long' | 'integer' | 'decimal' | 'numeric' | 'double' | 'float' | 'date' | 'time' | 'dateTime' | 'hexBinary' | 'string' | 'uri' | 'typedLiteral' | 'langString',
  value: boolean | number | bigint | string,
): boolean | number | string {
  if (typeof value === 'bigint') {
    return value.toString();
  }

  switch (type) {
    case 'boolean':
    case 'short':
    case 'int':
    case 'double':
    case 'float':
      return value as boolean | number;
    case 'long':
    case 'integer':
    case 'decimal':
    case 'numeric':
    case 'date':
    case 'time':
    case 'dateTime':
    case 'hexBinary':
    case 'string':
    case 'uri':
    case 'typedLiteral':
    case 'langString':
      return String(value);
  }
}
