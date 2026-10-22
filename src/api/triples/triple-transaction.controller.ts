import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsOptional, IsString, Matches, ValidateNested } from 'class-validator';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { AcceptsMutationToken, RequireScopes } from '../../auth/require-scopes.decorator';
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
  constructor(@Inject(TripleService) private readonly triples: TripleService) {}
  @Post('transaction') @HttpCode(200)
  @RequireScopes('triples:transaction')
  @AcceptsMutationToken()
  @ApiOperation({summary:'Validate and atomically replace exact triples; 409 on a stale graph or missing triple.'})
  @ApiOkResponse({description:'The transaction was validated and committed, or, with dryRun, validated only; the body reports the result and the state hash.'})
  @ApiHeader({name:'x-triple-mutation-token',required:false,description:'Deprecated: while TRIPLE_MUTATION_TOKEN is set, this header grants triples:transaction and shapes:write on this route. Use client credentials instead.'})
  execute(@Body() body: TripleTransactionDto) {
    return this.triples.mutateTriples({deleteTripleIds:body.deleteTripleIds,insert:body.insert.map(toCreateTripleInput),dryRun:body.dryRun ?? false,...(body.expectedStateHash ? {expectedStateHash:body.expectedStateHash} : {})});
  }
}
