import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';

import { RequireScopes } from '../../auth/require-scopes.decorator';
import { APP_CONFIG } from '../../config/config.constants';
import { TripleService } from '../../infrastructure/onedb-triples/triple.service';
import type { ExpandedTripleCollection } from '../../infrastructure/onedb-triples/triple.types';
import {
  CreateTripleBatchDto,
  CreateTripleDto,
  ExpandedTripleRetrievalQueryDto,
  SubjectGraphCollectionResponseDto,
  SubjectGraphSearchDto,
  TripleBatchResponseDto,
  TripleCollectionResponseDto,
  TripleQueryDto,
  TripleResponseDto,
  toTripleBatchResponseDto,
  toTripleResponseDto,
} from './triples.contracts';
import {
  toCreateTripleBatchInput,
  toCreateTripleInput,
  toSubjectGraphSearchInput,
  toSubjectTriplePage,
  toTripleFilterInput,
} from './triples.request-mapper';
import type { AppConfig } from '../../config/env.schema';
import {
  ApiErrorResponses,
  BODY_REFUSALS,
  DATABASE_UNAVAILABLE,
  INVALID_ON_BEHALF_OF,
  WRITE_UNAVAILABLE,
} from '../error-responses';
import { DatabaseIdPipe } from '../database-id.pipe';

@ApiTags('triples')
@Controller('triples')
export class TriplesController {
  constructor(
    @Inject(TripleService)
    private readonly tripleService: TripleService,
    @Inject(APP_CONFIG)
    private readonly config: AppConfig,
  ) {}

  @Post()
  @RequireScopes('triples:write')
  @ApiOperation({
    summary: 'Create a generic OneDB triple',
    description:
      'Stores a triple generically, with its values in the OneDB schema. The core API deliberately has no domain-specific routes, because those interpretations belong on top of the same triples. Before the commit the write is validated with SHACL Core against the stored shapes; a violation returns 400 and stores nothing.',
  })
  @ApiCreatedResponse({ type: TripleResponseDto })
  @ApiErrorResponses({
    400: `Invalid datatype, invalid value, disallowed extra fields, a SHACL violation (errors, appliedShapeIds, truncated), an invalid shapes graph (code InvalidShapesGraph) or ${INVALID_ON_BEHALF_OF}.`,
    ...BODY_REFUSALS,
    503: `${WRITE_UNAVAILABLE} The triple is read after the commit, so a 503 can follow a committed write; sending the same request again stores the triple once.`,
  })
  async createTriple(@Body() body: CreateTripleDto): Promise<TripleResponseDto> {
    const createdTriple = await this.tripleService.createTriple(toCreateTripleInput(body));

    return toTripleResponseDto(createdTriple);
  }

  @Post('batch')
  @RequireScopes('triples:write')
  @ApiOperation({
    summary: 'Create generic OneDB triples in batch',
    description:
      'Processes multiple generic triples on top of the same OneDB schema. all-or-nothing writes the whole batch in one transaction and validates the result once with SHACL Core before the commit; best-effort writes and validates each item in its own transaction and reports errors per item. A best-effort batch whose client closes the connection stops before its next item: the item that runs completes, and the items after it are not written.',
  })
  @ApiCreatedResponse({ type: TripleBatchResponseDto })
  @ApiErrorResponses({
    400: `Invalid batch mode, an empty items list or one above its maximum, faulty triple input, a SHACL violation (errors, appliedShapeIds, truncated), an invalid shapes graph (code InvalidShapesGraph) or ${INVALID_ON_BEHALF_OF}. In all-or-nothing mode an item that passes the request's schema check and fails before anything is written refuses the batch with its message and its index; a request that the schema check refuses has no index, and its message names the item by its path (items.<n>.…).`,
    ...BODY_REFUSALS,
    503: `${WRITE_UNAVAILABLE} An all-or-nothing batch with includeItems reads the written triples after the commit, so its 503 can follow a committed write; sending the same request again stores each triple once.`,
  })
  async createTripleBatch(
    @Body() body: CreateTripleBatchDto,
    @Req() request: FastifyRequest,
  ): Promise<TripleBatchResponseDto> {
    const result = await this.tripleService.createTripleBatch({
      ...toCreateTripleBatchInput(body, {
        maxItems: this.config.TRIPLE_BATCH_MAX_ITEMS,
        maxBestEffortItems: this.config.TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS,
      }),
      // The connection, not the request's stream: Node closes that once the body has been read.
      requestClosed: () => request.raw.socket?.destroyed === true,
    });

    return toTripleBatchResponseDto(result);
  }

  @Post('subjects/search')
  @RequireScopes('triples:read')
  @ApiOperation({
    summary: 'Find generic subject graphs by RDF patterns',
    description:
      'Finds subjects that match all given predicate/object patterns and returns the complete expanded graph per subject. A search takes at most TRIPLE_SEARCH_MAX_PATTERNS patterns (default 20) and TRIPLE_SEARCH_MAX_OBJECTS objects over all patterns (default 10,000); repeated ones count too. This remains generic RDF retrieval without domain-specific resource or process logic.',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: SubjectGraphCollectionResponseDto })
  @ApiErrorResponses({
    400: `Invalid pattern, empty object set, too many patterns or objects, an invalid limit, cursor or includeMetadata, or ${INVALID_ON_BEHALF_OF}.`,
    ...BODY_REFUSALS,
    503: DATABASE_UNAVAILABLE,
  })
  async findSubjectGraphs(
    @Body() body: SubjectGraphSearchDto,
  ): Promise<SubjectGraphCollectionResponseDto> {
    const input = toSubjectGraphSearchInput(body, {
      maxPatterns: this.config.TRIPLE_SEARCH_MAX_PATTERNS,
      maxObjects: this.config.TRIPLE_SEARCH_MAX_OBJECTS,
    });
    const result = await this.tripleService.findExpandedSubjectGraphs(input);

    return {
      items: result.items.map((graph) => ({
        subjectValueListId: graph.subjectValueListId,
        subject: graph.subject,
        triples: graph.triples.map((triple) => toTripleResponseDto(triple)),
      })),
      limit: input.limit,
      ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
    };
  }

  @Get(':tripleId')
  @RequireScopes('triples:read')
  @ApiOperation({
    summary: 'Read one generic OneDB triple',
    description:
      'Reads a triple through Triples and resolves subject, predicate and object back to valueList and the corresponding dt* values.',
  })
  @ApiParam({ name: 'tripleId', description: 'Exact Triple.id record.' })
  @ApiOkResponse({ type: TripleResponseDto })
  @ApiErrorResponses({
    400: `A tripleId that is not a positive database id, or ${INVALID_ON_BEHALF_OF}.`,
    404: 'Triple not found (message `Triple <id> was not found`).',
    503: DATABASE_UNAVAILABLE,
  })
  async getTripleById(
    @Param('tripleId', DatabaseIdPipe) tripleId: string,
  ): Promise<TripleResponseDto> {
    const triple = await this.tripleService.getExpandedTripleById(tripleId);

    return toTripleResponseDto(triple);
  }

  @Get('subjects/:subjectValueListId')
  @RequireScopes('triples:read')
  @ApiOperation({
    summary: 'Read expanded triples for one subject',
    description:
      'Reads the expanded triples of exactly one subject `valueList.id` generically, in ascending Triple.id, in pages of at most TRIPLE_SUBJECT_PAGE_SIZE triples (default 10,000): nextCursor is set when more follow, and the next page is read with cursor. This is a retrieval pattern on top of the same generic triple storage and adds no domain-specific view logic.',
  })
  @ApiParam({ name: 'subjectValueListId', description: 'Exact valueList.id of the subject.' })
  @ApiOkResponse({ type: TripleCollectionResponseDto })
  @ApiErrorResponses({
    400: `A subjectValueListId that is not a positive database id, an invalid cursor or includeMetadata, an unknown query field, or ${INVALID_ON_BEHALF_OF}.`,
    503: DATABASE_UNAVAILABLE,
  })
  async getTriplesBySubject(
    @Param('subjectValueListId', DatabaseIdPipe) subjectValueListId: string,
    @Query() query: ExpandedTripleRetrievalQueryDto,
  ): Promise<TripleCollectionResponseDto> {
    const page = toSubjectTriplePage(query, this.config.TRIPLE_SUBJECT_PAGE_SIZE);
    const result = await this.tripleService.getExpandedTriplesBySubject(subjectValueListId, page);

    return toSubjectPageResponse(result, page.limit);
  }

  @Get('subjects/:subjectValueListId/predicates/:predicateValueListId')
  @RequireScopes('triples:read')
  @ApiOperation({
    summary: 'Read expanded triples for one subject and predicate',
    description:
      'Reads expanded triples generically for exactly one combination of subject `valueList.id` and predicate `valueList.id`, without interpreting the triples substantively as datasets or screen models. Paged as GET /triples/subjects/{subjectValueListId}.',
  })
  @ApiParam({ name: 'subjectValueListId', description: 'Exact valueList.id of the subject.' })
  @ApiParam({ name: 'predicateValueListId', description: 'Exact valueList.id of the predicate.' })
  @ApiOkResponse({ type: TripleCollectionResponseDto })
  @ApiErrorResponses({
    400: `A subjectValueListId or predicateValueListId that is not a positive database id, an invalid cursor or includeMetadata, an unknown query field, or ${INVALID_ON_BEHALF_OF}.`,
    503: DATABASE_UNAVAILABLE,
  })
  async getTriplesBySubjectAndPredicate(
    @Param('subjectValueListId', DatabaseIdPipe) subjectValueListId: string,
    @Param('predicateValueListId', DatabaseIdPipe) predicateValueListId: string,
    @Query() query: ExpandedTripleRetrievalQueryDto,
  ): Promise<TripleCollectionResponseDto> {
    const page = toSubjectTriplePage(query, this.config.TRIPLE_SUBJECT_PAGE_SIZE);
    const result = await this.tripleService.getExpandedTriplesBySubjectAndPredicate(
      subjectValueListId,
      predicateValueListId,
      page,
    );

    return toSubjectPageResponse(result, page.limit);
  }

  @Get()
  @RequireScopes('triples:read')
  @ApiOperation({
    summary: 'Query generic OneDB triples',
    description:
      'Filters triples generically through Triple.id, valueList.id or exact semantic value pairs such as subjectType+subjectValue, without separate endpoint families per interpretation. With includeMetadata=false the collection response stays lighter because optional RDF metadata is not expanded.',
  })
  @ApiOkResponse({ type: TripleCollectionResponseDto })
  @ApiErrorResponses({
    400: `Invalid filter combination, unparseable filter value, an invalid limit, cursor or includeMetadata, an offset above TRIPLE_QUERY_MAX_OFFSET, an unknown query field, or ${INVALID_ON_BEHALF_OF}.`,
    503: DATABASE_UNAVAILABLE,
  })
  async findTriples(@Query() query: TripleQueryDto): Promise<TripleCollectionResponseDto> {
    const filters = toTripleFilterInput(query, { maxOffset: this.config.TRIPLE_QUERY_MAX_OFFSET });
    const collection = await this.tripleService.findExpandedTriples(filters);

    return {
      items: collection.items.map((item) => toTripleResponseDto(item)),
      limit: filters.limit,
      offset: filters.offset,
      ...(collection.nextCursor ? { nextCursor: collection.nextCursor } : {}),
    };
  }
}

function toSubjectPageResponse(
  result: ExpandedTripleCollection,
  limit: number,
): TripleCollectionResponseDto {
  return {
    items: result.items.map((item) => toTripleResponseDto(item)),
    limit,
    offset: 0,
    ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
  };
}
