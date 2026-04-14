import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDefined, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';

import type { ExpandedTriple, TripleRawDatatype } from '../../infrastructure/onedb-triples/triple.types';
import { TRIPLE_RAW_DATATYPES } from '../../infrastructure/onedb-triples/triple.types';
import type { OneDbDataTypeName, SupportedPrimitiveValue } from '../../infrastructure/onedb-values/one-db-value.types';

export class TripleComponentDto {
  @ApiProperty({
    enum: TRIPLE_RAW_DATATYPES,
    description: 'Semantisch neutraal datatype voor opslag via OneDB valueList en dt*-tabellen.',
  })
  @IsIn(TRIPLE_RAW_DATATYPES)
  type!: TripleRawDatatype;

  @ApiProperty({
    oneOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }],
    description:
      'Ruwe primitieve waarde. Voor integer en numeric mag dit ook een stringrepresentatie zijn om precisie te behouden.',
  })
  @IsDefined()
  value!: boolean | number | string;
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

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class TripleValueResponseDto {
  @ApiProperty()
  valueListId!: string;

  @ApiProperty()
  dataTypeId!: number;

  @ApiProperty({
    enum: [
      'dtTinyInt',
      'dtSmallInt',
      'dtInt',
      'dtBigInt',
      'dtNumeric',
      'dtChar',
      'dtVarChar',
      'dtNChar',
      'dtNVarChar',
      'dtNVarCharMax',
      'dtBit',
    ],
  })
  dataType!: OneDbDataTypeName;

  @ApiProperty({
    oneOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }],
  })
  rawValue!: SupportedPrimitiveValue;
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
