import { type ArgumentMetadata, Inject, Injectable, type PipeTransform } from '@nestjs/common';

import { APP_CONFIG } from '../config/config.constants';
import type { AppConfig } from '../config/env.schema';
import {
  CreateTripleBatchDto,
  SubjectGraphSearchDto,
  TripleTransactionDto,
} from './triples/triples.contracts';
import {
  arrayOf,
  assertBatchMaxima,
  assertSearchMaxima,
  assertTransactionMaxima,
  fieldOf,
} from './triples/triples.request-mapper';
import { ValidateSubjectAgainstShapeDto } from './validation/validation.contracts';
import { assertShapeMaxima } from './validation/validation.request-mapper';

/**
 * Counts the arrays of a request body against their maxima, each a setting, before the global
 * ValidationPipe transforms and validates their items (#251): the pipe's work grows with the items,
 * and a body far above a maximum would otherwise take seconds and hundreds of MiB to refuse. A body
 * above a maximum answers `400` with the maximum, the refusal of the request mapper or route, which
 * keeps its own check as a second line.
 *
 * The body is as sent, not yet validated: an array that is missing or of another type counts as
 * empty and is left to the ValidationPipe, as is an invalid `mode`, which only the maximum of every
 * batch bounds. The checks read the lengths of the arrays and no element beyond the bounded ones
 * whose arrays count together (the patterns of a search, the properties of a JSON shape).
 *
 * A global pipe of the application (`APP_PIPE`): Nest runs those before the pipes that
 * `configureHttpApp` adds, the ValidationPipe among them.
 */
@Injectable()
export class RequestMaximaPipe implements PipeTransform<unknown, unknown> {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'body') return value;
    const config = this.config;
    switch (metadata.metatype) {
      case CreateTripleBatchDto:
        assertBatchMaxima(arrayOf(value, 'items'), fieldOf(value, 'mode') === 'best-effort', {
          maxItems: config.TRIPLE_BATCH_MAX_ITEMS,
          maxBestEffortItems: config.TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS,
        });
        break;
      case TripleTransactionDto:
        assertTransactionMaxima(arrayOf(value, 'insert'), arrayOf(value, 'deleteTripleIds'), {
          maxInserts: config.TRIPLE_TRANSACTION_MAX_INSERTS,
          maxDeletes: config.TRIPLE_TRANSACTION_MAX_DELETES,
        });
        break;
      case SubjectGraphSearchDto:
        assertSearchMaxima(arrayOf(value, 'patterns'), {
          maxPatterns: config.TRIPLE_SEARCH_MAX_PATTERNS,
          maxObjects: config.TRIPLE_SEARCH_MAX_OBJECTS,
        });
        break;
      case ValidateSubjectAgainstShapeDto:
        assertShapeMaxima(arrayOf(fieldOf(value, 'shape'), 'properties'), {
          maxProperties: config.VALIDATION_SHAPE_MAX_PROPERTIES,
          maxInValues: config.VALIDATION_SHAPE_MAX_IN_VALUES,
        });
        break;
    }
    return value;
  }
}
