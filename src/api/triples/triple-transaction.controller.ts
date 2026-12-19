import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDefined,
  IsObject,
  IsOptional,
  Matches,
  ValidateNested,
} from 'class-validator';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { RequireScopes } from '../../auth/require-scopes.decorator';
import { APP_CONFIG } from '../../infrastructure/db/database.constants';
import { TripleService } from '../../infrastructure/onedb-triples/triple.service';
import { IsDatabaseId } from '../../validation/database-id.validator';
import { CreateTripleDto } from './triples.contracts';
import { assertAtMost, toCreateTripleInput } from './triples.request-mapper';
import type { AppConfig } from '../../validation/env.schema';
import { toShapeValidationResponseDto } from '../validation/validation.contracts';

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

@ApiTags('triples')
@Controller('triples')
export class TripleTransactionController {
  constructor(
    @Inject(TripleService) private readonly triples: TripleService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}
  @Post('transaction')
  @HttpCode(200)
  @RequireScopes('triples:transaction')
  @ApiOperation({
    summary:
      'Validate and atomically replace exact triples; 409 on a stale graph or missing triple.',
  })
  @ApiOkResponse({
    description:
      'The transaction was validated and committed, or, with dryRun, validated only; the body reports the result and the state hash.',
  })
  async execute(@Body() body: TripleTransactionDto) {
    assertAtMost(body.insert, this.config.TRIPLE_TRANSACTION_MAX_INSERTS, 'insert', 'triples');
    assertAtMost(
      body.deleteTripleIds,
      this.config.TRIPLE_TRANSACTION_MAX_DELETES,
      'deleteTripleIds',
      'IDs',
    );
    const result = await this.triples.mutateTriples({
      deleteTripleIds: body.deleteTripleIds,
      insert: body.insert.map(toCreateTripleInput),
      dryRun: body.dryRun ?? false,
      ...(body.expectedStateHash ? { expectedStateHash: body.expectedStateHash } : {}),
    });
    // The report in the validation report's one contract, as the validation routes give it.
    return { ...result, validation: toShapeValidationResponseDto(result.validation) };
  }
}
