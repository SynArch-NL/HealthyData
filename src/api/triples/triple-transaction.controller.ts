import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireScopes } from '../../auth/require-scopes.decorator';
import { APP_CONFIG } from '../../config/config.constants';
import { TripleService } from '../../infrastructure/onedb-triples/triple.service';
import {
  TripleTransactionDto,
  TripleTransactionResponseDto,
  toTripleTransactionResponseDto,
} from './triples.contracts';
import { assertTransactionMaxima, toCreateTripleInput } from './triples.request-mapper';
import type { AppConfig } from '../../config/env.schema';
import {
  ApiErrorResponses,
  BODY_REFUSALS,
  INVALID_ON_BEHALF_OF,
  WRITE_UNAVAILABLE,
} from '../error-responses';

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
    type: TripleTransactionResponseDto,
    description:
      'The transaction was validated and committed, or, with dryRun, validated only; the body reports the result and the state hash.',
  })
  @ApiErrorResponses({
    400: `Invalid input, more inserts or deletions than their maximum, a commit without expectedStateHash, a triple that may not be written or deleted, a SHACL violation of a commit (errors, appliedShapeIds, truncated), an invalid shapes graph (code InvalidShapesGraph) or ${INVALID_ON_BEHALF_OF}.`,
    409: 'A triple id to delete does not exist or is listed twice (message `Deleted triples are missing or duplicated`), or the touched subject graphs no longer have the hash of expectedStateHash (message `Touched subject graphs have changed`).',
    ...BODY_REFUSALS,
    503: WRITE_UNAVAILABLE,
  })
  async execute(@Body() body: TripleTransactionDto): Promise<TripleTransactionResponseDto> {
    // RequestMaximaPipe has counted them before the ValidationPipe; this check stays for a caller
    // without the pipes.
    assertTransactionMaxima(body.insert, body.deleteTripleIds, {
      maxInserts: this.config.TRIPLE_TRANSACTION_MAX_INSERTS,
      maxDeletes: this.config.TRIPLE_TRANSACTION_MAX_DELETES,
    });
    const result = await this.triples.mutateTriples({
      deleteTripleIds: body.deleteTripleIds,
      insert: body.insert.map(toCreateTripleInput),
      dryRun: body.dryRun ?? false,
      ...(body.expectedStateHash ? { expectedStateHash: body.expectedStateHash } : {}),
    });
    return toTripleTransactionResponseDto(result);
  }
}
