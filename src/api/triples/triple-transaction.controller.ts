import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireScopes } from '../../auth/require-scopes.decorator';
import { APP_CONFIG } from '../../config/config.constants';
import { TripleService } from '../../infrastructure/onedb-triples/triple.service';
import { TripleTransactionDto } from './triples.contracts';
import { assertAtMost, toCreateTripleInput } from './triples.request-mapper';
import type { AppConfig } from '../../config/env.schema';
import { toShapeValidationResponseDto } from '../validation/validation.contracts';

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
