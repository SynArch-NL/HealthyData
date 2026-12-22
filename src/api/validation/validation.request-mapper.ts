import { BadRequestException } from '@nestjs/common';

import { asHttpError } from '../../common/errors/http-error.util';
import { parseTripleBodyComponent } from '../triples/triple-rdf-term';
import { arrayOf, assertAtMost } from '../triples/triples.request-mapper';
import { integerFromDecimalDigits } from '../../validation/decimal-digits.transform';
import type { ShapeDefinition } from '../../validation/shacl/shape-definition';
import { ValidateSubjectAgainstShapeDto } from './validation.contracts';

/**
 * The maxima of a JSON shape: its properties (`VALIDATION_SHAPE_MAX_PROPERTIES`), and the `in`
 * values of all of them together (`VALIDATION_SHAPE_MAX_IN_VALUES`).
 */
export interface ShapeDefinitionLimits {
  maxProperties: number;
  maxInValues: number;
}

/**
 * Refuses the properties of a JSON shape above their maxima, and their `in` values together; counts
 * them only, and reads the `in` values of at most `maxProperties` properties.
 */
export function assertShapeMaxima(
  properties: readonly unknown[],
  limits: ShapeDefinitionLimits,
): void {
  assertAtMost(properties, limits.maxProperties, 'shape.properties', 'properties');
  // Every value counts as sent, repeated ones too, as the objects of the subject search.
  const inValues = properties.reduce<number>(
    (total, property) => total + arrayOf(property, 'in').length,
    0,
  );
  if (inValues > limits.maxInValues) {
    throw new BadRequestException(
      `shape.properties must contain at most ${limits.maxInValues} in values together`,
    );
  }
}

export function toShapeDefinition(
  dto: ValidateSubjectAgainstShapeDto['shape'],
  limits: ShapeDefinitionLimits,
): ShapeDefinition {
  // RequestMaximaPipe has counted them before the ValidationPipe; this check stays for a caller
  // without the pipes.
  assertShapeMaxima(dto.properties, limits);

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
  const minCount = resolveCount(property, 'minCount');
  const maxCount = resolveCount(property, 'maxCount');

  if (minCount !== undefined && maxCount !== undefined && minCount > maxCount) {
    throw new BadRequestException(
      `shape property ${property.path} has minCount ${minCount} greater than maxCount ${maxCount}`,
    );
  }

  return {
    path: property.path,
    ...(property.class ? { class: property.class } : {}),
    ...(property.datatype ? { datatype: property.datatype } : {}),
    ...(property.nodeKind ? { nodeKind: property.nodeKind } : {}),
    ...(property.in && property.in.length > 0
      ? { in: property.in.map(toAllowedValueDefinition) }
      : {}),
    ...(minCount !== undefined ? { minCount } : {}),
    ...(maxCount !== undefined ? { maxCount } : {}),
  };
}

/**
 * The DTO's rule again, as a second line (#200): `@IsOptional()` lets null through, and a caller
 * may skip the pipe.
 */
function resolveCount(
  property: ValidateSubjectAgainstShapeDto['shape']['properties'][number],
  name: 'minCount' | 'maxCount',
): number | undefined {
  if (property[name] === undefined) {
    return undefined;
  }

  const count = integerFromDecimalDigits(property[name]);

  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
    throw new BadRequestException(
      `shape property ${property.path} has a ${name} that is not a non-negative integer`,
    );
  }

  return count;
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
      // The value the parse of its datatype gives; `CoreValidationService.explicit` writes its
      // lexical form into the shapes graph.
      rawValue: parsed.value,
      ...(parsed.rdfDatatype ? { rdfDatatype: parsed.rdfDatatype } : {}),
      ...(parsed.language !== undefined ? { language: parsed.language } : {}),
    };
  } catch (caught: unknown) {
    // Only the parser's refusal of the input is the client's error; anything else is HD's, and the
    // exception filter answers it with 500 and without its text (#174).
    const error = asHttpError(caught);
    if (error instanceof BadRequestException) {
      throw new BadRequestException(error.message.replaceAll('object', 'shape property in-value'));
    }

    throw error;
  }
}
