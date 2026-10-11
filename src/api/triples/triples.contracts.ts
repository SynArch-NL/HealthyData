import { ApiHideProperty, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  Matches,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

import type {
  ExpandedTriple,
  TripleBatchCreateResult,
  TripleBatchResultItem,
  TripleRawDatatype,
} from '../../infrastructure/onedb-triples/triple.types';
import {
  TRIPLE_BATCH_MODES,
  TRIPLE_DEFAULT_LIMIT,
  TRIPLE_MAX_LIMIT,
  TRIPLE_RAW_DATATYPES,
} from '../../infrastructure/onedb-triples/triple.types';
import type { OneDbDataTypeName, SupportedPrimitiveValue } from '../../infrastructure/onedb-values/one-db-value.types';
import { AreFieldsMutuallyExclusive } from '../../validation/mutually-exclusive-fields.validator';
import { IsOptionalFieldPairComplete } from '../../validation/optional-field-pair.validator';
import { RDF_TERM_TYPES, SUPPORTED_RDF_LITERAL_DATATYPES, type RdfTermType } from './triple-rdf-term';

export class TripleComponentDto {
  @ApiPropertyOptional({
    enum: TRIPLE_RAW_DATATYPES,
    description:
      'Legacy datatypeveld voor de bestaande API-vorm. Voor nieuwe clients heeft RDF-term invoer via term of termType de voorkeur.',
  })
  @IsOptional()
  @IsIn(TRIPLE_RAW_DATATYPES)
  type?: TripleRawDatatype;

  @ApiPropertyOptional({
    oneOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }],
    description:
      'Legacy waardeveld of gestructureerde RDF lexical form. Voor expliciete RDF-typed literals kan dit samen met termType="literal" en datatype worden gebruikt.',
  })
  @IsOptional()
  value?: boolean | number | string;

  @ApiPropertyOptional({
    description:
      'Turtle-achtige RDF-term. Voorbeelden: <https://example.org/Patient/1>, 2, true, "tekst", "2026-04-15T13:45:00Z"^^xsd:dateTime',
  })
  @IsOptional()
  @IsString()
  term?: string;

  @ApiPropertyOptional({
    enum: RDF_TERM_TYPES,
    description: 'Gestructureerde RDF-vorm: iri of literal.',
  })
  @IsOptional()
  @IsIn(RDF_TERM_TYPES)
  termType?: RdfTermType;

  @ApiPropertyOptional({
    description:
      `Optioneel RDF datatype voor gestructureerde literal-invoer. Ondersteunde prefixed namen: ${SUPPORTED_RDF_LITERAL_DATATYPES.join(', ')}. De volledige XSD datatype-IRI in <...>-vorm is ook toegestaan.`,
  })
  @IsOptional()
  @IsString()
  datatype?: string;
}

export class CreateTripleDto {
  @ApiProperty({ type: TripleComponentDto })
  @ValidateNested()
  @Type(() => TripleComponentDto)
  subject!: TripleComponentDto;

  @ApiProperty({ type: TripleComponentDto })
  @ValidateNested()
  @Type(() => TripleComponentDto)
  predicate!: TripleComponentDto;

  @ApiProperty({ type: TripleComponentDto })
  @ValidateNested()
  @Type(() => TripleComponentDto)
  object!: TripleComponentDto;
}

export class CreateTripleBatchDto {
  @ApiPropertyOptional({
    enum: TRIPLE_BATCH_MODES,
    default: 'all-or-nothing',
    description:
      'Batchmodus. all-or-nothing rolt de hele batch terug bij de eerste fout; best-effort verwerkt elk item afzonderlijk en rapporteert fouten per item.',
  })
  @IsOptional()
  @IsIn(TRIPLE_BATCH_MODES)
  mode?: 'all-or-nothing' | 'best-effort';

  @ApiPropertyOptional({
    default: true,
    description:
      'Neem succesvolle uitgeschreven triples op in de response. Bij false blijven tellingen en eventuele best-effort fouten beschikbaar, maar worden succesvolle tripleprojecties overgeslagen.',
  })
  @IsOptional()
  @IsBoolean()
  includeItems?: boolean;

  @ApiProperty({ type: CreateTripleDto, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateTripleDto)
  items!: CreateTripleDto[];
}

export class SubjectGraphPatternDto {
  @ApiProperty({ type: TripleComponentDto, description: 'Predicate dat op hetzelfde subject moet voorkomen.' })
  @ValidateNested()
  @Type(() => TripleComponentDto)
  predicate!: TripleComponentDto;

  @ApiProperty({ type: TripleComponentDto, isArray: true, description: 'Een of meer toegestane objectwaarden voor dit predicate.' })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => TripleComponentDto)
  objects!: TripleComponentDto[];
}

export class SubjectGraphSearchDto {
  @ApiProperty({ type: SubjectGraphPatternDto, isArray: true, description: 'Alle patronen moeten op hetzelfde subject matchen.' })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SubjectGraphPatternDto)
  patterns!: SubjectGraphPatternDto[];

  @ApiPropertyOptional({ default: TRIPLE_DEFAULT_LIMIT, minimum: 1, maximum: TRIPLE_MAX_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(TRIPLE_MAX_LIMIT)
  limit?: number;

  @ApiPropertyOptional({ description: 'Cursor van de vorige subject-graphpagina.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Matches(/^[1-9]\d*$/, { message: 'cursor must be a positive numeric database id' })
  cursor?: string;

  @ApiPropertyOptional({ default: false, description: 'Neem RDF-termmetadata mee wanneer die voor de client nodig is.' })
  @IsOptional()
  @IsBoolean()
  includeMetadata?: boolean;
}

export class TripleQueryDto {
  @ApiPropertyOptional({ description: 'Exact Triple.id filter.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  tripleId?: string;

  @ApiPropertyOptional({ description: 'Exact valueList.id filter voor subject.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  subjectId?: string;

  @ApiPropertyOptional({ description: 'Exact valueList.id filter voor predicate.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  predicateId?: string;

  @ApiPropertyOptional({ description: 'Exact valueList.id filter voor object.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  objectId?: string;

  @ApiPropertyOptional({
    enum: TRIPLE_RAW_DATATYPES,
    description:
      'Optioneel semantisch datatype voor exacte subjectwaarde-filtering. Gebruik altijd samen met subjectValue.',
  })
  @IsOptional()
  @IsIn(TRIPLE_RAW_DATATYPES)
  subjectType?: TripleRawDatatype;

  @ApiPropertyOptional({ description: 'Exacte ruwe subjectwaarde. Gebruik altijd samen met subjectType.' })
  @IsOptional()
  @IsString()
  subjectValue?: string;

  @ApiPropertyOptional({
    enum: TRIPLE_RAW_DATATYPES,
    description:
      'Optioneel semantisch datatype voor exacte predicatewaarde-filtering. Gebruik altijd samen met predicateValue.',
  })
  @IsOptional()
  @IsIn(TRIPLE_RAW_DATATYPES)
  predicateType?: TripleRawDatatype;

  @ApiPropertyOptional({ description: 'Exacte ruwe predicatewaarde. Gebruik altijd samen met predicateType.' })
  @IsOptional()
  @IsString()
  predicateValue?: string;

  @ApiPropertyOptional({
    enum: TRIPLE_RAW_DATATYPES,
    description:
      'Optioneel semantisch datatype voor exacte objectwaarde-filtering. Gebruik altijd samen met objectValue.',
  })
  @IsOptional()
  @IsIn(TRIPLE_RAW_DATATYPES)
  objectType?: TripleRawDatatype;

  @ApiPropertyOptional({ description: 'Exacte ruwe objectwaarde. Gebruik altijd samen met objectType.' })
  @IsOptional()
  @IsString()
  objectValue?: string;

  @ApiPropertyOptional({ default: TRIPLE_DEFAULT_LIMIT, minimum: 1, maximum: TRIPLE_MAX_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(TRIPLE_MAX_LIMIT)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @ApiPropertyOptional({
    description:
      'Cursorvariant voor oplopende Triple.id paging. Geeft records terug met een hogere Triple.id dan de opgegeven cursor. Gebruik niet samen met offset.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Matches(/^[1-9]\d*$/, { message: 'cursor must be a positive numeric database id' })
  cursor?: string;

  @ApiPropertyOptional({
    default: true,
    description:
      'Wanneer false worden rdfTermType, rdfDatatype en rdfTerm niet meegeëxpandeerd in de collectie-respons, zodat de read path lichter blijft.',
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
  includeMetadata?: boolean;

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
}

export class TripleValueResponseDto {
  @ApiProperty()
  valueListId!: string;

  @ApiProperty()
  dataTypeId!: number;

  @ApiProperty({
    enum: [
      'dtShort',
      'dtInt',
      'dtLong',
      'dtDecimal',
      'dtInteger',
      'dtFloat',
      'dtDouble',
      'dtDate',
      'dtTime',
      'dtDateTime',
      'dtString',
      'dtBoolean',
      'dtBinary',
    ],
  })
  dataType!: OneDbDataTypeName;

  @ApiProperty({
    oneOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }],
  })
  rawValue!: SupportedPrimitiveValue;

  @ApiPropertyOptional({
    enum: RDF_TERM_TYPES,
    description:
      'RDF-termsoort wanneer die uit opgeslagen metadata-triples kan worden afgeleid of uit de opgeslagen waarde kan worden geinferreerd. Kan ontbreken wanneer een collectie-read met includeMetadata=false is opgevraagd.',
  })
  rdfTermType?: RdfTermType;

  @ApiPropertyOptional({
    description:
      `Optioneel RDF datatype voor literals wanneer dat uit opgeslagen metadata-triples kan worden afgeleid. Ondersteunde waarden: ${SUPPORTED_RDF_LITERAL_DATATYPES.join(', ')}.`,
  })
  rdfDatatype?: string;

  @ApiPropertyOptional({
    description: 'Canonieke RDF-termweergave van de component in Turtle-achtige notatie.',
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

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  offset!: number;

  @ApiPropertyOptional({
    description:
      'Cursor voor de volgende pagina wanneer cursor-based pagination is gebruikt en er meer records beschikbaar zijn.',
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

  @ApiProperty()
  limit!: number;

  @ApiPropertyOptional({ description: 'Cursor voor de volgende pagina wanneer er meer subjects beschikbaar zijn.' })
  nextCursor?: string;
}

export class ExpandedTripleRetrievalQueryDto {
  @ApiPropertyOptional({
    default: true,
    description:
      'Wanneer false worden rdfTermType, rdfDatatype en rdfTerm niet meegeÃ«xpandeerd in de respons.',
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
  includeMetadata?: boolean;
}

export class TripleBatchItemErrorResponseDto {
  @ApiProperty()
  statusCode!: number;

  @ApiProperty()
  message!: string;
}

export class TripleBatchItemResponseDto {
  @ApiProperty()
  index!: number;

  @ApiProperty()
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
      triple: toTripleResponseDto(item.triple),
    };
  }

  return {
    index: item.index,
    success: false,
    error: { ...item.error },
  };
}
