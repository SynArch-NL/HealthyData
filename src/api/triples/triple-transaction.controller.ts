import { Body, Controller, Headers, HttpCode, Inject, Post, ForbiddenException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsOptional, IsString, Matches, ValidateNested } from 'class-validator';
import { timingSafeEqual } from 'node:crypto';
import { ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { APP_CONFIG } from '../../infrastructure/db/database.constants';
import type { AppConfig } from '../../validation/env.schema';
import { TripleService } from '../../infrastructure/onedb-triples/triple.service';
import { CreateTripleDto } from './triples.contracts';
import { toCreateTripleInput } from './triples.request-mapper';

export class TripleTransactionDto {
  @ApiProperty({type:[String],description:'Exact existing triple IDs to delete; no pattern deletes.'})
  @IsArray() @IsString({each:true}) @Matches(/^[1-9]\d*$/, {each:true}) deleteTripleIds!: string[];
  @ApiProperty({type:()=>CreateTripleDto,isArray:true})
  @IsArray() @ValidateNested({each:true}) @Type(() => CreateTripleDto) insert!: CreateTripleDto[];
  @ApiPropertyOptional({description:'Touched subject-graph SHA-256 from dry-run; required for commit.'})
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) expectedStateHash?: string;
  @ApiPropertyOptional({default:false})
  @IsOptional() @IsBoolean() dryRun?: boolean;
}

@ApiTags('triples')
@Controller('triples')
export class TripleTransactionController {
  constructor(@Inject(TripleService) private readonly triples: TripleService, @Inject(APP_CONFIG) private readonly config: AppConfig) {}
  @Post('transaction') @HttpCode(200)
  @ApiOperation({summary:'Validate and atomically replace exact triples; 409 on a stale graph or missing triple.'})
  @ApiHeader({name:'x-triple-mutation-token',required:true,description:'Separate management token; disabled when unconfigured.'})
  execute(@Headers('x-triple-mutation-token') token: string | undefined, @Body() body: TripleTransactionDto) {
    const expected = Buffer.from(this.config.TRIPLE_MUTATION_TOKEN), supplied = Buffer.from(token ?? '');
    if (!expected.length || supplied.length !== expected.length || !timingSafeEqual(supplied,expected)) throw new ForbiddenException('Triple transaction management token required');
    return this.triples.mutateTriples({deleteTripleIds:body.deleteTripleIds,insert:body.insert.map(toCreateTripleInput),dryRun:body.dryRun ?? false,...(body.expectedStateHash ? {expectedStateHash:body.expectedStateHash} : {})});
  }
}
