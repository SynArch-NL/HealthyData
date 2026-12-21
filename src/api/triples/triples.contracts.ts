import { ApiHideProperty, ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsObject,
  IsInt,
  Matches,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import type {
  ExpandedTriple,
  TripleBatchCreateResult,
  TripleBatchResultItem,
  TripleTransactionResult,
} from '../../infrastructure/onedb-triples/triple.types';
import type { TripleRawDatatype } from '../../domain/triples/triple-values';
import {
  TRIPLE_BATCH_MODES,
  TRIPLE_DEFAULT_INCLUDE_METADATA,
  TRIPLE_DEFAULT_LIMIT,
  TRIPLE_MAX_LIMIT,
  TRIPLE_MAX_OFFSET,
} from '../../infrastructure/onedb-triples/triple.types';
import { TRIPLE_RAW_DATATYPES } from '../../domain/triples/triple-values';
import { XSD_NAMESPACE } from '../../domain/rdf/rdf-namespaces';
import { ONE_DB_VALUE_MAPPINGS } from '../../infrastructure/onedb-values/one-db-value.mapping';
import type {
  OneDbDataTypeName,
  SupportedPrimitiveValue,
} from '../../infrastructure/onedb-values/one-db-value.types';
import { IsDatabaseId, IsScalar } from '../../validation/database-id.validator';
import { decimalDigits } from '../../validation/decimal-digits.transform';
import { queryBoolean } from '../../validation/query-boolean.transform';
import { AreFieldsMutuallyExclusive } from '../../validation/mutually-exclusive-fields.validator';
import { IsOptionalFieldPairComplete } from '../../validation/optional-field-pair.validator';
import {
  RDF_TERM_TYPES,
  SUPPORTED_RDF_LITERAL_DATATYPES,
  type RdfTermType,
} from './triple-rdf-term';
import {
  ShapeValidationResponseDto,
  toShapeValidationResponseDto,
} from '../validation/validation.contracts';

/**
 * An absent field is fine, a `null` is not: `@IsOptional()` would let `null` through to the mapper,
 * where a string method on it would be an internal error instead of a `400`.
 */
const IfPresent = () => ValidateIf((_, value: unknown) => value !== undefined);

/** `includeMetadata`, with the same default on every route that reads triples (#130). */
const INCLUDE_METADATA =
  'Whether the values carry rdfTermType, rdfDatatype and rdfTerm: true by default, on every route that reads triples; false leaves them out.';
const INCLUDE_METADATA_QUERY = `${INCLUDE_METADATA} The query takes true or false, in any case.`;

export class TripleComponentDto {
  @ApiPropertyOptional({
    enum: TRIPLE_RAW_DATATYPES,
    description:
      'Legacy datatype field for the existing API form. For new clients, RDF term input through term or termType is preferred.',
  })
  @IfPresent()
  @IsIn(TRIPLE_RAW_DATATYPES)
  type?: TripleRawDatatype;

  @ApiPropertyOptional({
    oneOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }],
    description:
      'Legacy value field or structured RDF lexical form. For explicit RDF typed literals this can be used together with termType="literal" and datatype.',
  })
  @IfPresent()
  @IsScalar()
  value?: boolean | number | string;

  @ApiPropertyOptional({
    description:
      'Turtle-like RDF term. Examples: <https://example.org/Patient/1>, 2, true, "text", "tekst"@nl, "2026-04-15T13:45:00Z"^^xsd:dateTime. An IRI is absolute and holds no whitespace, control, line or paragraph separator or bidirectional formatting characters or <>"{}|^`\\, and a % only in a percent-encoding; an xsd:anyURI literal may be relative (ADR 0009).',
  })
  @IfPresent()
  @IsString()
  term?: string;

  @ApiPropertyOptional({
    enum: RDF_TERM_TYPES,
    description: 'Structured RDF form: iri or literal.',
  })
  @IfPresent()
  @IsIn(RDF_TERM_TYPES)
  termType?: RdfTermType;

  @ApiPropertyOptional({
    description: `Optional RDF datatype for structured literal input. Supported prefixed names: ${SUPPORTED_RDF_LITERAL_DATATYPES.join(', ')}. The full datatype IRI in <...> form is also allowed. rdf:langString needs a language.`,
  })
  @IfPresent()
  @IsString()
  datatype?: string;

  @ApiPropertyOptional({
    description:
      'Language tag of a language-tagged literal (rdf:langString), with termType="literal" and the lexical form as a string value; only an object can be one. It must be a well-formed BCP 47 tag and is stored and returned in lower case. A datatype other than rdf:langString cannot be combined with it.',
    example: 'nl',
  })
  @IfPresent()
  @IsString()
  language?: string;
}

export class CreateTripleDto {
  @ApiProperty({
    type: TripleComponentDto,
    description: 'An IRI: only the object of a triple can be a literal (ADR 0009).',
  })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => TripleComponentDto)
  subject!: TripleComponentDto;

  @ApiProperty({
    type: TripleComponentDto,
    description: 'An IRI: only the object of a triple can be a literal (ADR 0009).',
  })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => TripleComponentDto)
  predicate!: TripleComponentDto;

  @ApiProperty({ type: TripleComponentDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => TripleComponentDto)
  object!: TripleComponentDto;
}

export class CreateTripleBatchDto {
  @ApiPropertyOptional({
    enum: TRIPLE_BATCH_MODES,
    default: 'all-or-nothing',
    description:
      'Batch mode. all-or-nothing rolls back the whole batch on the first error; best-effort processes each item separately and reports errors per item.',
  })
  @IsOptional()
  @IsIn(TRIPLE_BATCH_MODES)
  mode?: 'all-or-nothing' | 'best-effort';

  @ApiPropertyOptional({
    default: true,
    description:
      'Include successfully written triples in the response. With false, counts and any best-effort errors remain available, but successful triple projections are skipped.',
  })
  @IsOptional()
  @IsBoolean()
  includeItems?: boolean;

  @ApiProperty({
    type: CreateTripleDto,
    isArray: true,
    description:
      'At most TRIPLE_BATCH_MAX_ITEMS items (default 250,000), and at most TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS (default 100) in a best-effort batch, which validates each item on its own.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsDefined()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => CreateTripleDto)
  items!: CreateTripleDto[];
}

export class SubjectGraphPatternDto {
  @ApiProperty({
    type: TripleComponentDto,
    description: 'Predicate that must occur on the same subject.',
  })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => TripleComponentDto)
  predicate!: TripleComponentDto;

  @ApiProperty({
    type: TripleComponentDto,
    isArray: true,
    description: 'One or more allowed object values for this predicate.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsDefined()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => TripleComponentDto)
  objects!: TripleComponentDto[];
}

export class SubjectGraphSearchDto {
  @ApiProperty({
    type: SubjectGraphPatternDto,
    isArray: true,
    description: 'All patterns must match on the same subject.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsDefined()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => SubjectGraphPatternDto)
  patterns!: SubjectGraphPatternDto[];

  @ApiPropertyOptional({
    type: 'integer',
    default: TRIPLE_DEFAULT_LIMIT,
    minimum: 1,
    maximum: TRIPLE_MAX_LIMIT,
    description:
      'The number of items per page: subjects, each with all of its triples, not triples. A JSON integer, or a string of decimal digits such as "10".',
  })
  @IsOptional()
  // A JSON integer, or a string of decimal digits as GET /triples takes it (#193): a boolean, a
  // hexadecimal or exponent string, a sign or spaces stay as sent, so that @IsInt() refuses them.
  @Transform(decimalDigits)
  @IsInt()
  @Min(1)
  @Max(TRIPLE_MAX_LIMIT)
  limit?: number;

  @ApiPropertyOptional({ description: 'Cursor from the previous subject graph page.' })
  @IsOptional()
  @IsDatabaseId()
  cursor?: string;

  @ApiPropertyOptional({
    default: TRIPLE_DEFAULT_INCLUDE_METADATA,
    description: `${INCLUDE_METADATA} A JSON boolean. The default was false until 2026-12-20.`,
  })
  @IsOptional()
  @IsBoolean()
  includeMetadata?: boolean;
}

export class TripleQueryDto {
  @ApiPropertyOptional({ description: 'Exact Triple.id filter.' })
  @IsOptional()
  @IsDatabaseId()
  tripleId?: string;

  @ApiPropertyOptional({ description: 'Exact valueList.id filter for subject.' })
  @IsOptional()
  @IsDatabaseId()
  subjectId?: string;

  @ApiPropertyOptional({ description: 'Exact valueList.id filter for predicate.' })
  @IsOptional()
  @IsDatabaseId()
  predicateId?: string;

  @ApiPropertyOptional({ description: 'Exact valueList.id filter for object.' })
  @IsOptional()
  @IsDatabaseId()
  objectId?: string;

  @ApiPropertyOptional({
    enum: TRIPLE_RAW_DATATYPES,
    description:
      'Optional semantic datatype for exact subject value filtering. Always use together with subjectValue.',
  })
  @IsOptional()
  @IsIn(TRIPLE_RAW_DATATYPES)
  subjectType?: TripleRawDatatype;

  @ApiPropertyOptional({
    description: 'Exact raw subject value. Always use together with subjectType.',
  })
  @IsOptional()
  @IsString()
  subjectValue?: string;

  @ApiPropertyOptional({
    enum: TRIPLE_RAW_DATATYPES,
    description:
      'Optional semantic datatype for exact predicate value filtering. Always use together with predicateValue.',
  })
  @IsOptional()
  @IsIn(TRIPLE_RAW_DATATYPES)
  predicateType?: TripleRawDatatype;

  @ApiPropertyOptional({
    description: 'Exact raw predicate value. Always use together with predicateType.',
  })
  @IsOptional()
  @IsString()
  predicateValue?: string;

  @ApiPropertyOptional({
    enum: TRIPLE_RAW_DATATYPES,
    description:
      'Optional semantic datatype for exact object value filtering. Always use together with objectValue.',
  })
  @IsOptional()
  @IsIn(TRIPLE_RAW_DATATYPES)
  objectType?: TripleRawDatatype;

  @ApiPropertyOptional({
    description: 'Exact raw object value. Always use together with objectType.',
  })
  @IsOptional()
  @IsString()
  objectValue?: string;

  @ApiPropertyOptional({
    type: 'integer',
    default: TRIPLE_DEFAULT_LIMIT,
    minimum: 1,
    maximum: TRIPLE_MAX_LIMIT,
    description: 'The page size: the most triples a page holds.',
  })
  @IsOptional()
  @Transform(decimalDigits)
  @IsInt()
  @Min(1)
  @Max(TRIPLE_MAX_LIMIT)
  limit?: number;

  @ApiPropertyOptional({
    type: 'integer',
    default: 0,
    minimum: 0,
    maximum: TRIPLE_MAX_OFFSET,
    description:
      'At most TRIPLE_QUERY_MAX_OFFSET (default 100,000): PostgreSQL reads the rows an offset skips. A deeper page uses cursor.',
  })
  @IsOptional()
  @Transform(decimalDigits)
  @IsInt()
  @Min(0)
  @Max(TRIPLE_MAX_OFFSET)
  offset?: number;

  @ApiPropertyOptional({
    description:
      'Cursor variant for ascending Triple.id paging. Returns records with a higher Triple.id than the given cursor. Do not use together with offset.',
  })
  @IsOptional()
  @IsDatabaseId()
  cursor?: string;

  @ApiPropertyOptional({
    default: TRIPLE_DEFAULT_INCLUDE_METADATA,
    description: INCLUDE_METADATA_QUERY,
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeMetadata?: boolean;

  // The four members below only carry validators that compare two fields of the query:
  // class-validator runs them through the decorators, and no code reads the members.
  // biome-ignore-start lint/correctness/noUnusedPrivateClassMembers: they carry validators
  @ApiHideProperty()
  @IsOptionalFieldPairComplete('subjectType', 'subjectValue', {
    message: 'subjectType and subjectValue must be provided together for semantic filtering',
  })
  private readonly subjectSemanticFilterPair?: undefined;

  @ApiHideProperty()
  @IsOptionalFieldPairComplete('predicateType', 'predicateValue', {
    message: 'predicateType and predicateValue must be provided together for semantic filtering',
  })
  private readonly predicateSemanticFilterPair?: undefined;

  @ApiHideProperty()
  @IsOptionalFieldPairComplete('objectType', 'objectValue', {
    message: 'objectType and objectValue must be provided together for semantic filtering',
  })
  private readonly objectSemanticFilterPair?: undefined;

  @ApiHideProperty()
  @AreFieldsMutuallyExclusive('cursor', 'offset', {
    message: 'cursor and offset cannot be used together; choose one pagination mode',
  })
  private readonly cursorOffsetMutualExclusion?: undefined;
  // biome-ignore-end lint/correctness/noUnusedPrivateClassMembers: they carry validators
}

export class TripleValueResponseDto {
  @ApiProperty()
  valueListId!: string;

  @ApiProperty()
  dataTypeId!: number;

  @ApiProperty({
    enum: ONE_DB_VALUE_MAPPINGS.map((mapping) => mapping.dataType),
    description:
      'The typed value table that holds the value. Each table holds one RDF term kind: IRIs in dtIri, xsd:string literals in dtString, literals of another datatype without a table of their own (such as xsd:anyURI) in dtTypedLiteral, language-tagged literals in dtLangString.',
  })
  dataType!: OneDbDataTypeName;

  @ApiProperty({
    oneOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }],
  })
  rawValue!: SupportedPrimitiveValue;

  @ApiPropertyOptional({
    enum: RDF_TERM_TYPES,
    description:
      'RDF term kind, which follows from the table that holds the value. Missing when the read was requested with includeMetadata=false.',
  })
  rdfTermType?: RdfTermType;

  @ApiPropertyOptional({
    description: `RDF datatype of a literal, which follows from the table that holds the value. Supported values: ${SUPPORTED_RDF_LITERAL_DATATYPES.join(', ')}. A value of a datatype that the API does not take, which only SQL outside the API stores, gets the absolute IRI of its datatype.`,
  })
  rdfDatatype?: string;

  @ApiPropertyOptional({
    description:
      'Language tag, in lower case, of a language-tagged literal (dtLangString, rdfDatatype rdf:langString); rawValue is its lexical form. Part of the stored value, so present with includeMetadata=false too.',
  })
  language?: string;

  @ApiPropertyOptional({
    description: `The absolute IRI of the datatype of a value in dtTypedLiteral, such as ${XSD_NAMESPACE}anyURI; present on such a value only. Part of the stored value, so present with includeMetadata=false too; rdfDatatype gives the prefixed name where the API has one.`,
    example: `${XSD_NAMESPACE}anyURI`,
  })
  datatype?: string;

  @ApiPropertyOptional({
    description: 'Canonical RDF term representation of the component in Turtle-like notation.',
  })
  rdfTerm?: string;
}

export class TripleResponseDto {
  @ApiProperty()
  tripleId!: string;

  @ApiProperty()
  subjectValueListId!: string;

  @ApiProperty()
  predicateValueListId!: string;

  @ApiProperty()
  objectValueListId!: string;

  @ApiProperty({ type: TripleValueResponseDto })
  subject!: TripleValueResponseDto;

  @ApiProperty({ type: TripleValueResponseDto })
  predicate!: TripleValueResponseDto;

  @ApiProperty({ type: TripleValueResponseDto })
  object!: TripleValueResponseDto;
}

export class TripleCollectionResponseDto {
  @ApiProperty({ type: TripleResponseDto, isArray: true })
  items!: TripleResponseDto[];

  @ApiProperty({
    type: 'integer',
    description:
      'The page size: the most triples (items) a page holds. On GET /triples the limit of the request; on GET /triples/subjects/{subjectValueListId} and its predicate route TRIPLE_SUBJECT_PAGE_SIZE.',
  })
  limit!: number;

  @ApiProperty()
  offset!: number;

  @ApiPropertyOptional({
    description:
      'Cursor for the next page when cursor-based pagination is used and more records are available.',
  })
  nextCursor?: string;
}

export class SubjectGraphResponseDto {
  @ApiProperty()
  subjectValueListId!: string;

  @ApiProperty({ type: TripleValueResponseDto })
  subject!: TripleValueResponseDto;

  @ApiProperty({ type: TripleResponseDto, isArray: true })
  triples!: TripleResponseDto[];
}

export class SubjectGraphCollectionResponseDto {
  @ApiProperty({ type: SubjectGraphResponseDto, isArray: true })
  items!: SubjectGraphResponseDto[];

  @ApiProperty({
    type: 'integer',
    description:
      'The number of items a page holds at most: subjects, each with all of its triples, not triples. The limit of the request.',
  })
  limit!: number;

  @ApiPropertyOptional({
    description: 'Cursor for the next page when more subjects are available.',
  })
  nextCursor?: string;
}

export class ExpandedTripleRetrievalQueryDto {
  @ApiPropertyOptional({
    default: TRIPLE_DEFAULT_INCLUDE_METADATA,
    description: INCLUDE_METADATA_QUERY,
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeMetadata?: boolean;

  @ApiPropertyOptional({
    description:
      'The nextCursor of the previous page: the triples with a higher Triple.id. A page holds at most TRIPLE_SUBJECT_PAGE_SIZE triples (default 10,000); nextCursor is set when more follow.',
  })
  @IsOptional()
  @IsDatabaseId()
  cursor?: string;
}

export class TripleBatchItemErrorResponseDto {
  @ApiProperty()
  statusCode!: number;

  @ApiProperty()
  message!: string;

  @ApiPropertyOptional({
    description:
      'The violations of an item that fails validation, as in the 400 of a write (docs/api/api-layer.md, "Validation reports").',
    type: 'array',
    items: { $ref: getSchemaPath('ValidationErrorDto') },
  })
  errors?: unknown;

  @ApiPropertyOptional({ isArray: true, type: String })
  appliedShapeIds?: unknown;

  @ApiPropertyOptional({
    description: "Present and true when the item's report was cut at SHACL_MAX_REPORT_RESULTS.",
  })
  truncated?: true;

  @ApiPropertyOptional({
    description: 'The machine-readable reason, such as ValidationTimeout or LockTimeout.',
  })
  code?: string;

  @ApiPropertyOptional({
    description: 'Set with code on a 503: whether the same item can succeed when it is sent again.',
  })
  retryable?: boolean;
}

export class TripleBatchItemResponseDto {
  @ApiProperty()
  index!: number;

  @ApiProperty({
    description:
      'Whether the item committed. With includeItems, an item that succeeded has its triple as stored; a best-effort item that committed and could not be read back afterwards succeeded without it (docs/api/api-layer.md, "Batch Behavior").',
  })
  success!: boolean;

  @ApiPropertyOptional({ type: TripleResponseDto })
  triple?: TripleResponseDto;

  @ApiPropertyOptional({ type: TripleBatchItemErrorResponseDto })
  error?: TripleBatchItemErrorResponseDto;
}

export class TripleBatchResponseDto {
  @ApiProperty({ enum: TRIPLE_BATCH_MODES })
  mode!: 'all-or-nothing' | 'best-effort';

  @ApiProperty()
  total!: number;

  @ApiProperty()
  succeeded!: number;

  @ApiProperty()
  failed!: number;

  @ApiProperty({ type: TripleBatchItemResponseDto, isArray: true })
  items!: TripleBatchItemResponseDto[];
}

export function toTripleResponseDto(triple: ExpandedTriple): TripleResponseDto {
  return {
    tripleId: triple.tripleId,
    subjectValueListId: triple.subjectValueListId,
    predicateValueListId: triple.predicateValueListId,
    objectValueListId: triple.objectValueListId,
    subject: { ...triple.subject },
    predicate: { ...triple.predicate },
    object: { ...triple.object },
  };
}

export function toTripleBatchResponseDto(batch: TripleBatchCreateResult): TripleBatchResponseDto {
  return {
    mode: batch.mode,
    total: batch.total,
    succeeded: batch.succeeded,
    failed: batch.failed,
    items: batch.items.map(toTripleBatchItemResponseDto),
  };
}

function toTripleBatchItemResponseDto(item: TripleBatchResultItem): TripleBatchItemResponseDto {
  if (item.success) {
    return {
      index: item.index,
      success: true,
      ...(item.triple ? { triple: toTripleResponseDto(item.triple) } : {}),
    };
  }

  return {
    index: item.index,
    success: false,
    error: { ...item.error },
  };
}

/** The body of `POST /triples/transaction`: exact deletions and inserts in one transaction. */
export class TripleTransactionDto {
  @ApiProperty({
    type: [String],
    description:
      'Exact existing triple IDs to delete; no pattern deletes. At most TRIPLE_TRANSACTION_MAX_DELETES (default 250,000).',
  })
  @IsArray()
  @IsDatabaseId({ each: true })
  deleteTripleIds!: string[];
  @ApiProperty({
    type: () => CreateTripleDto,
    isArray: true,
    description: 'The triples to insert: at most TRIPLE_TRANSACTION_MAX_INSERTS (default 250,000).',
  })
  @IsDefined()
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => CreateTripleDto)
  insert!: CreateTripleDto[];
  @ApiPropertyOptional({
    description: 'Touched subject-graph SHA-256 from dry-run; required for commit.',
  })
  @IsOptional()
  @Matches(/^[a-f0-9]{64}$/)
  expectedStateHash?: string;
  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

/** The answer of `POST /triples/transaction`, to a dry run and to a commit (#130). */
export class TripleTransactionResponseDto {
  @ApiProperty({ description: 'Whether this was a dry run, which writes nothing.' })
  dryRun!: boolean;

  @ApiProperty({
    pattern: '^[a-f0-9]{64}$',
    description:
      'The SHA-256 of the touched subject graphs that was checked: on a dry run, the hash to send back as expectedStateHash with the commit; on a commit, the expectedStateHash that the request sent.',
  })
  expectedStateHash!: string;

  @ApiProperty({ type: 'integer', description: 'The number of triples deleted, or to delete.' })
  deletedCount!: number;

  @ApiProperty({
    type: 'integer',
    description: 'The number of inserts, or of inserts to make, as the request lists them.',
  })
  insertedCount!: number;

  @ApiProperty({
    type: ShapeValidationResponseDto,
    description:
      'The validation report: of the intended end state on a dry run, of the dataset as written on a commit.',
  })
  validation!: ShapeValidationResponseDto;

  @ApiPropertyOptional({
    type: [String],
    description:
      'On a commit only: the id of the triple of each insert, in the order of insert. An insert of a triple that was stored already, or that the request lists twice, gets the id of the stored triple.',
  })
  insertedTripleIds?: string[];

  @ApiPropertyOptional({
    pattern: '^[a-f0-9]{64}$',
    description:
      'On a commit only: the SHA-256 of the touched subject graphs after the commit, computed as a dry run computes expectedStateHash. A dry run of a next change that touches the same subjects returns it while their graphs stay unchanged.',
  })
  stateHash?: string;
}

export function toTripleTransactionResponseDto(
  result: TripleTransactionResult,
): TripleTransactionResponseDto {
  const answer = {
    dryRun: result.dryRun,
    expectedStateHash: result.expectedStateHash,
    deletedCount: result.deletedCount,
    insertedCount: result.insertedCount,
    // The report in the validation report's one contract, as the validation routes give it.
    validation: toShapeValidationResponseDto(result.validation),
  };
  return result.dryRun
    ? answer
    : { ...answer, insertedTripleIds: [...result.insertedTripleIds], stateHash: result.stateHash };
}
