import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsDefined,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

import { SUPPORTED_RDF_LITERAL_DATATYPES } from '../../domain/rdf/rdf-datatype-registry';
import { XSD_NAMESPACE } from '../../domain/rdf/rdf-namespaces';
import {
  RDF_TERM_TYPES,
  TRIPLE_RAW_DATATYPES,
  type RdfTermType,
  type TripleRawDatatype,
} from '../../domain/triples/triple-values';
import { decimalDigits } from '../../validation/decimal-digits.transform';
import { MaxCodeUnits } from '../../validation/max-code-units.validator';
import type { CoreTerm, CoreTriple } from '../../validation/shacl/core-dataset';
import type { ShapeDefinition } from '../../validation/shacl/shape-definition';
import { SUPPORTED_SHACL_NODE_KINDS } from '../../validation/shacl/shacl-node-kind';
import type {
  ShapeValidationError,
  ShapeValidationResult,
} from '../../validation/shacl/validation.types';

/**
 * The longest IRI of a JSON shape, in UTF-16 code units: its `id` and `targetClass`, and the `path`
 * and `class` of each property (#249).
 */
export const SHAPE_IRI_MAX_LENGTH = 2048;

export class ShapePropertyDefinitionDto {
  @ApiProperty({
    description: 'sh:path as an absolute IRI, of at most 2,048 UTF-16 code units.',
    maxLength: SHAPE_IRI_MAX_LENGTH,
  })
  @IsString()
  @MaxCodeUnits(SHAPE_IRI_MAX_LENGTH)
  path!: string;

  @ApiPropertyOptional({
    description: 'Optional sh:class as an absolute IRI, of at most 2,048 UTF-16 code units.',
    maxLength: SHAPE_IRI_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxCodeUnits(SHAPE_IRI_MAX_LENGTH)
  class?: string;

  @ApiPropertyOptional({
    enum: SUPPORTED_RDF_LITERAL_DATATYPES,
    description: 'Optional sh:datatype.',
  })
  @IsOptional()
  @IsString()
  datatype?: ShapeDefinition['properties'][number]['datatype'];

  @ApiPropertyOptional({
    enum: SUPPORTED_SHACL_NODE_KINDS,
    description:
      'Optional sh:nodeKind. Blank-node variants are accepted, but the core API itself writes only iri and literal terms.',
  })
  @IsOptional()
  @IsString()
  nodeKind?: ShapeDefinition['properties'][number]['nodeKind'];

  @ApiPropertyOptional({
    type: () => ShapeAllowedValueDto,
    isArray: true,
    description:
      'Optional sh:in value list. The values of all properties together are at most VALIDATION_SHAPE_MAX_IN_VALUES (default 10,000; the setting takes at most 12,000). It uses the same generic RDF term input form as the triple API.',
  })
  @IsOptional()
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ShapeAllowedValueDto)
  in?: ShapeAllowedValueDto[];

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 0,
    description: 'Optional sh:minCount: a JSON integer, or a string of decimal digits such as "1".',
  })
  @IsOptional()
  @Transform(decimalDigits)
  @IsInt()
  @Min(0)
  minCount?: number;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 0,
    description: 'Optional sh:maxCount: a JSON integer, or a string of decimal digits such as "1".',
  })
  @IsOptional()
  @Transform(decimalDigits)
  @IsInt()
  @Min(0)
  maxCount?: number;
}

export class ShapeAllowedValueDto {
  @ApiPropertyOptional({
    oneOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }],
    description:
      'Legacy value field or structured RDF lexical form for an allowed value within sh:in.',
  })
  @IsOptional()
  value?: boolean | number | string;

  @ApiPropertyOptional({
    description:
      'Turtle-like RDF term for an allowed sh:in value. Examples: <https://example.org/status/final>, "final", "definitief"@nl, 2, true',
  })
  @IsOptional()
  @IsString()
  term?: string;

  @ApiPropertyOptional({
    enum: RDF_TERM_TYPES,
    description: 'Structured RDF form for an allowed sh:in value.',
  })
  @IsOptional()
  // The kinds of a triple component (TripleComponentDto): an unknown one is refused, not compared
  // (#174).
  @IsIn(RDF_TERM_TYPES)
  termType?: RdfTermType;

  @ApiPropertyOptional({
    description: 'Optional RDF datatype for structured literal input within sh:in.',
  })
  @IsOptional()
  @IsString()
  datatype?: string;

  @ApiPropertyOptional({
    description: 'Language tag of a language-tagged literal within sh:in, as in the triple API.',
  })
  @IsOptional()
  @IsString()
  language?: string;

  @ApiPropertyOptional({
    enum: TRIPLE_RAW_DATATYPES,
    description:
      'Legacy datatype field for an allowed sh:in value. For new clients, RDF term input through term or termType is preferred.',
  })
  @IsOptional()
  @IsIn(TRIPLE_RAW_DATATYPES)
  type?: TripleRawDatatype;
}

export class ShapeDefinitionDto {
  @ApiProperty({
    description: 'Generic identifier of the shape definition, of at most 2,048 UTF-16 code units.',
    maxLength: SHAPE_IRI_MAX_LENGTH,
  })
  @IsString()
  @MaxCodeUnits(SHAPE_IRI_MAX_LENGTH)
  id!: string;

  @ApiProperty({
    description: 'sh:targetClass as an absolute IRI, of at most 2,048 UTF-16 code units.',
    maxLength: SHAPE_IRI_MAX_LENGTH,
  })
  @IsString()
  @MaxCodeUnits(SHAPE_IRI_MAX_LENGTH)
  targetClass!: string;

  @ApiProperty({
    type: ShapePropertyDefinitionDto,
    isArray: true,
    description: 'At most VALIDATION_SHAPE_MAX_PROPERTIES properties (default 1,000).',
  })
  @IsDefined()
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ShapePropertyDefinitionDto)
  properties!: ShapePropertyDefinitionDto[];

  @ApiPropertyOptional({
    description: 'Optional source indication for the caller, for example code or triples.',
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
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => ShapeDefinitionDto)
  shape!: ShapeDefinitionDto;
}

export class ValidationErrorDto {
  @ApiProperty({
    type: String,
    description:
      'The result code, which names the SHACL constraint component of the result, such as MinCountViolation, or <Name>Violation for a component without a code of its own (PatternViolation). TargetClassMismatch, of POST /validation/subjects/{subjectValueListId} only: the subject lacks the JSON shape\'s targetClass. docs/api/api-layer.md, "Validation reports", lists the codes.',
    example: 'MinCountViolation',
  })
  code!: ShapeValidationError['code'];

  @ApiProperty()
  shapeId!: string;

  @ApiProperty()
  subject!: string;

  @ApiPropertyOptional({
    description:
      'The property path: the IRI of a predicate path, or otherwise SPARQL property path syntax with full IRIs (^<p> inverse, <p>* <p>+ <p>? repeated, (<p>|<q>) alternative, / sequence).',
  })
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

  @ApiPropertyOptional({
    description: 'The number of distinct value terms, telling apart language tags and datatypes.',
  })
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

  @ApiProperty({ type: [String] })
  appliedShapeIds!: string[];

  @ApiProperty({ type: ValidationErrorDto, isArray: true })
  errors!: ValidationErrorDto[];

  @ApiPropertyOptional({ type: ValidationErrorDto, isArray: true })
  warnings?: ValidationErrorDto[];

  @ApiPropertyOptional({
    description:
      'Whether there are no results of any severity; on the resolved route, those of the subject.',
  })
  conforms?: boolean;

  @ApiPropertyOptional({
    description:
      'Present and true when the report holds fewer results than were found: at most SHACL_MAX_REPORT_RESULTS, nested details included, violations before warnings. valid and conforms count every result.',
  })
  truncated?: true;
}

export class ResolvedShapeQueryDto {
  @ApiPropertyOptional({
    description:
      'When true, the current subject graph and the stored shape graph are also returned, so callers can inspect the generic validation context. Requires the triples:read scope as well, since the subject graph holds data.',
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

  @ApiPropertyOptional({ description: 'Lower-case tag of a language-tagged literal.' })
  language?: string;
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

  @ApiProperty({
    oneOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }],
  })
  rawValue!: boolean | number | string;

  @ApiProperty()
  rdfTermType!: string;

  @ApiPropertyOptional()
  rdfDatatype?: string;

  @ApiPropertyOptional({ description: 'Lower-case tag of a language-tagged literal.' })
  language?: string;

  @ApiPropertyOptional({
    description: `The absolute IRI of the datatype of a value in dtTypedLiteral, such as ${XSD_NAMESPACE}anyURI; present on such a value only. rdfDatatype gives the prefixed name where the API has one.`,
    example: `${XSD_NAMESPACE}anyURI`,
  })
  datatype?: string;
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

/** A term of a stored shape triple, as the validator reads it (`CoreTerm`). */
export class ShapeTermResponseDto implements CoreTerm {
  @ApiProperty({ enum: ['iri', 'literal'], description: 'The kind of RDF term.' })
  type!: 'iri' | 'literal';

  @ApiProperty({ description: 'The IRI, or the lexical form of a literal.' })
  value!: string;

  @ApiPropertyOptional({
    description: `The absolute IRI of the datatype of a literal, such as ${XSD_NAMESPACE}integer.`,
  })
  datatype?: string;

  @ApiPropertyOptional({ description: 'Lower-case tag of a language-tagged literal.' })
  language?: string;
}

/** A stored shape triple, as the validator reads it (`CoreTriple`). */
export class ShapeTripleResponseDto implements CoreTriple {
  @ApiProperty({ description: 'The id of the triple.' })
  id!: string;

  @ApiProperty({ type: ShapeTermResponseDto })
  subject!: ShapeTermResponseDto;

  @ApiProperty({ type: ShapeTermResponseDto })
  predicate!: ShapeTermResponseDto;

  @ApiProperty({ type: ShapeTermResponseDto })
  object!: ShapeTermResponseDto;
}

export class ResolvedShapeCollectionResponseDto {
  @ApiProperty({ type: ResolvedShapeSummaryDto, isArray: true })
  shapes!: ResolvedShapeSummaryDto[];

  @ApiPropertyOptional({ type: SubjectValidationGraphValueDto })
  subject?: SubjectValidationGraphValueDto;

  @ApiPropertyOptional({ type: SubjectValidationGraphTripleDto, isArray: true })
  triples?: SubjectValidationGraphTripleDto[];

  @ApiPropertyOptional({
    type: ShapeTripleResponseDto,
    isArray: true,
    description:
      'Complete stored RDF shape graph, including nested shapes, lists and paths; legacy summaries are not authoritative.',
  })
  shapeTriples?: ShapeTripleResponseDto[];
}

export function toShapeValidationResponseDto(
  result: ShapeValidationResult,
): ShapeValidationResponseDto {
  return {
    valid: result.valid,
    appliedShapeIds: [...result.appliedShapeIds],
    errors: result.errors.map((error) => ({ ...error })),
    ...(result.warnings ? { warnings: result.warnings } : {}),
    ...(result.conforms !== undefined ? { conforms: result.conforms } : {}),
    ...(result.truncated ? { truncated: true as const } : {}),
  };
}

/** The runtime limits of `GET /validation/capabilities`, from the settings of the same names. */
export class ValidationLimitsResponseDto {
  @ApiProperty({
    type: 'integer',
    description:
      "SHACL_MUTATION_TIMEOUT_MS: how long the engine may run for a write's validation, in milliseconds.",
  })
  mutationTimeoutMs!: number;

  @ApiProperty({
    type: 'integer',
    description:
      'SHACL_AUDIT_TIMEOUT_MS: how long the engine may run for POST /validation/dataset and the subject routes, in milliseconds.',
  })
  auditTimeoutMs!: number;

  @ApiProperty({
    type: 'integer',
    description:
      'SHACL_MAX_DATA_TRIPLES: the most triples a validation reads; above it, 503 ValidationResourceLimit.',
  })
  maxDataTriples!: number;

  @ApiProperty({
    type: 'integer',
    description: 'SHACL_MAX_REPORT_RESULTS: the most results a report holds before it is cut.',
  })
  maxReportResults!: number;

  @ApiProperty({
    type: 'integer',
    description:
      'SHACL_WORKER_MAX_OLD_GENERATION_MB: the heap limit of the validation process, in MiB.',
  })
  workerMaxOldGenerationMb!: number;
}

/** `storedShapes` of `GET /validation/capabilities` (#145). */
export class StoredShapesResponseDto {
  @ApiProperty({
    enum: ['incremental', 'full', 'unknown'],
    description:
      'As this instance last read the stored shapes. incremental: a write that does not touch the shapes validates only what it can affect, unless that takes longer to read than a full validation or leads to a literal that cannot be looked up. full: every write validates in full. unknown: this instance has not read the shapes since it started or since they last changed.',
  })
  validation!: 'incremental' | 'full' | 'unknown';

  @ApiPropertyOptional({
    description:
      'Present unless validation is incremental: why not, such as `incremental validation is off`. A text for people; its wording may change.',
  })
  reason?: string;
}

/** The answer of `GET /validation/capabilities`; fields may be added to it. */
export class ValidationCapabilitiesResponseDto {
  @ApiProperty({ description: 'The SHACL engine.', example: 'shacl-engine' })
  engine!: string;

  @ApiProperty({ description: 'The version of the engine.', example: '1.1.3' })
  engineVersion!: string;

  @ApiProperty({ description: 'The supported profile.', example: 'SHACL Core 1.0' })
  profile!: string;

  @ApiProperty({ description: 'Where data and shapes are stored.', example: 'OneDB triples' })
  storage!: string;

  @ApiProperty({
    type: [String],
    description:
      'What the validator refuses: SHACL extensions, recursive shapes, and the SHACL Core parameters or uses of them that it does not support.',
  })
  unsupported!: string[];

  @ApiProperty({
    description: 'SHACL_INCREMENTAL_VALIDATION: whether incremental validation is on.',
  })
  incrementalValidation!: boolean;

  @ApiProperty({ type: ValidationLimitsResponseDto })
  limits!: ValidationLimitsResponseDto;

  @ApiProperty({
    type: StoredShapesResponseDto,
    description:
      'Whether the stored shapes let a write validate incrementally, as this instance last read them.',
  })
  storedShapes!: StoredShapesResponseDto;
}
