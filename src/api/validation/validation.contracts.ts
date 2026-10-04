import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

import { SUPPORTED_RDF_LITERAL_DATATYPES } from '../../domain/rdf/rdf-datatype-registry';
import type { ShapeDefinition } from '../../validation/shacl/shape-definition';
import { SUPPORTED_SHACL_NODE_KINDS } from '../../validation/shacl/shacl-node-kind';
import type {
  ShapeValidationError,
  ShapeValidationResult,
} from '../../validation/shacl/validation.types';

export class ShapePropertyDefinitionDto {
  @ApiProperty({ description: 'sh:path als absolute IRI.' })
  @IsString()
  path!: string;

  @ApiPropertyOptional({ description: 'Optionele sh:class als absolute IRI.' })
  @IsOptional()
  @IsString()
  class?: string;

  @ApiPropertyOptional({
    enum: SUPPORTED_RDF_LITERAL_DATATYPES,
    description: 'Optionele sh:datatype binnen de ondersteunde pragmatische SHACL-subset.',
  })
  @IsOptional()
  @IsString()
  datatype?: ShapeDefinition['properties'][number]['datatype'];

  @ApiPropertyOptional({
    enum: SUPPORTED_SHACL_NODE_KINDS,
    description:
      'Optionele sh:nodeKind binnen de pragmatische SHACL-subset. Blank-node varianten worden wel gelezen en gevalideerd, maar de huidige kern-API schrijft zelf alleen iri- en literal-termen.',
  })
  @IsOptional()
  @IsString()
  nodeKind?: ShapeDefinition['properties'][number]['nodeKind'];

  @ApiPropertyOptional({
    type: () => ShapeAllowedValueDto,
    isArray: true,
    description:
      'Optionele sh:in-waardenlijst. Deze gebruikt dezelfde generieke RDF-term invoervorm als de triple-API.',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ShapeAllowedValueDto)
  in?: ShapeAllowedValueDto[];

  @ApiPropertyOptional({ minimum: 0, description: 'Optionele sh:minCount.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minCount?: number;

  @ApiPropertyOptional({ minimum: 0, description: 'Optionele sh:maxCount.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxCount?: number;
}

export class ShapeAllowedValueDto {
  @ApiPropertyOptional({
    oneOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }],
    description:
      'Legacy waardeveld of gestructureerde RDF lexical form voor een toegestane waarde binnen sh:in.',
  })
  @IsOptional()
  value?: boolean | number | string;

  @ApiPropertyOptional({
    description:
      'Turtle-achtige RDF-term voor een toegestane sh:in-waarde. Voorbeelden: <https://example.org/status/final>, "final", 2, true',
  })
  @IsOptional()
  @IsString()
  term?: string;

  @ApiPropertyOptional({
    enum: ['iri', 'literal'],
    description: 'Gestructureerde RDF-vorm voor een toegestane sh:in-waarde.',
  })
  @IsOptional()
  @IsString()
  termType?: 'iri' | 'literal';

  @ApiPropertyOptional({
    description: 'Optioneel RDF datatype voor gestructureerde literal-invoer binnen sh:in.',
  })
  @IsOptional()
  @IsString()
  datatype?: string;

  @ApiPropertyOptional({
    enum: [
      'boolean',
      'short',
      'int',
      'long',
      'integer',
      'decimal',
      'numeric',
      'double',
      'float',
      'date',
      'time',
      'dateTime',
      'hexBinary',
      'string',
      'uri',
    ],
    description:
      'Legacy datatypeveld voor een toegestane sh:in-waarde. Voor nieuwe clients heeft RDF-term invoer via term of termType de voorkeur.',
  })
  @IsOptional()
  @IsString()
  type?: string;
}

export class ShapeDefinitionDto {
  @ApiProperty({ description: 'Generieke identifier van de shape-definitie.' })
  @IsString()
  id!: string;

  @ApiProperty({ description: 'sh:targetClass als absolute IRI.' })
  @IsString()
  targetClass!: string;

  @ApiProperty({ type: ShapePropertyDefinitionDto, isArray: true })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ShapePropertyDefinitionDto)
  properties!: ShapePropertyDefinitionDto[];

  @ApiPropertyOptional({
    description: 'Optionele bronindicatie voor de caller, bijvoorbeeld code of triples.',
  })
  @IsOptional()
  @IsString()
  source?: ShapeDefinition['source'];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;
}

export class ValidateSubjectAgainstShapeDto {
  @ApiProperty({ type: ShapeDefinitionDto })
  @ValidateNested()
  @Type(() => ShapeDefinitionDto)
  shape!: ShapeDefinitionDto;
}

export class ValidationErrorDto {
  @ApiProperty()
  code!: ShapeValidationError['code'];

  @ApiProperty()
  shapeId!: string;

  @ApiProperty()
  subject!: string;

  @ApiPropertyOptional()
  path?: string;

  @ApiProperty()
  message!: string;

  @ApiPropertyOptional()
  expectedNodeKind?: string;

  @ApiPropertyOptional()
  actualNodeKind?: string;

  @ApiPropertyOptional()
  expectedClass?: string;

  @ApiPropertyOptional()
  expectedDatatype?: string;

  @ApiPropertyOptional()
  actualDatatype?: string;

  @ApiPropertyOptional()
  actualCount?: number;

  @ApiPropertyOptional()
  focusNode?: string;

  @ApiPropertyOptional()
  sourceShape?: string;

  @ApiPropertyOptional()
  constraintComponent?: string;

  @ApiPropertyOptional()
  severity?: string;

  @ApiPropertyOptional({ type: () => ValidationErrorDto, isArray: true })
  details?: ValidationErrorDto[];
}

export class ShapeValidationResponseDto {
  @ApiProperty()
  valid!: boolean;

  @ApiProperty({ isArray: true })
  appliedShapeIds!: string[];

  @ApiProperty({ type: ValidationErrorDto, isArray: true })
  errors!: ValidationErrorDto[];

  @ApiPropertyOptional({ type: ValidationErrorDto, isArray: true })
  warnings?: ValidationErrorDto[];

  @ApiPropertyOptional()
  conforms?: boolean;
}

export class ResolvedShapeQueryDto {
  @ApiPropertyOptional({
    description:
      'Wanneer true wordt ook de actuele subject-graph meegegeven, zodat callers generieke validatiecontext kunnen inspecteren.',
    default: false,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || typeof value === 'boolean') {
      return value;
    }

    if (typeof value === 'string') {
      const normalizedValue = value.trim().toLowerCase();

      if (normalizedValue === 'true') {
        return true;
      }

      if (normalizedValue === 'false') {
        return false;
      }
    }

    return value;
  })
  @IsBoolean()
  includeGraph?: boolean;
}

export class ResolvedShapeSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  targetClass!: string;

  @ApiProperty()
  source!: string;

  @ApiPropertyOptional()
  description?: string;

  @ApiProperty({ type: () => ResolvedShapePropertyDefinitionDto, isArray: true })
  properties!: ResolvedShapePropertyDefinitionDto[];
}

export class ShapeAllowedValueResponseDto {
  @ApiProperty({ enum: ['iri', 'literal'] })
  rdfTermType!: 'iri' | 'literal';

  @ApiProperty({
    oneOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }],
  })
  rawValue!: boolean | number | string;

  @ApiPropertyOptional()
  rdfDatatype?: string;
}

export class ResolvedShapePropertyDefinitionDto {
  @ApiProperty()
  path!: string;

  @ApiPropertyOptional()
  class?: string;

  @ApiPropertyOptional({
    enum: SUPPORTED_RDF_LITERAL_DATATYPES,
  })
  datatype?: ShapeDefinition['properties'][number]['datatype'];

  @ApiPropertyOptional({
    enum: SUPPORTED_SHACL_NODE_KINDS,
  })
  nodeKind?: ShapeDefinition['properties'][number]['nodeKind'];

  @ApiPropertyOptional({ type: ShapeAllowedValueResponseDto, isArray: true })
  in?: ShapeAllowedValueResponseDto[];

  @ApiPropertyOptional()
  minCount?: number;

  @ApiPropertyOptional()
  maxCount?: number;
}

export class SubjectValidationGraphValueDto {
  @ApiProperty()
  valueListId!: string;

  @ApiProperty()
  dataTypeId!: number;

  @ApiProperty()
  dataType!: string;

  @ApiProperty()
  rawValue!: boolean | number | string;

  @ApiProperty()
  rdfTermType!: string;

  @ApiPropertyOptional()
  rdfDatatype?: string;
}

export class SubjectValidationGraphTripleDto {
  @ApiProperty()
  tripleId!: string;

  @ApiProperty()
  subjectValueListId!: string;

  @ApiProperty()
  predicateValueListId!: string;

  @ApiProperty()
  objectValueListId!: string;

  @ApiProperty({ type: SubjectValidationGraphValueDto })
  subject!: SubjectValidationGraphValueDto;

  @ApiProperty({ type: SubjectValidationGraphValueDto })
  predicate!: SubjectValidationGraphValueDto;

  @ApiProperty({ type: SubjectValidationGraphValueDto })
  object!: SubjectValidationGraphValueDto;
}

export class ResolvedShapeCollectionResponseDto {
  @ApiProperty({ type: ResolvedShapeSummaryDto, isArray: true })
  shapes!: ResolvedShapeSummaryDto[];

  @ApiPropertyOptional({ type: SubjectValidationGraphValueDto })
  subject?: SubjectValidationGraphValueDto;

  @ApiPropertyOptional({ type: SubjectValidationGraphTripleDto, isArray: true })
  triples?: SubjectValidationGraphTripleDto[];

  @ApiPropertyOptional({ description: 'Complete stored RDF shape graph, including nested shapes, lists and paths; legacy summaries are not authoritative.' })
  shapeTriples?: import('../../validation/shacl/core-dataset').CoreTriple[];
}

export function toShapeValidationResponseDto(
  result: ShapeValidationResult,
): ShapeValidationResponseDto {
  return {
    valid: result.valid,
    appliedShapeIds: [...result.appliedShapeIds],
    errors: result.errors.map((error) => ({ ...error })),
    ...(result.warnings ? {warnings:result.warnings} : {}),
    ...(result.conforms !== undefined ? {conforms:result.conforms} : {}),
  };
}
