import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { TripleService } from '../../infrastructure/onedb-triples/triple.service';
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
  toTripleFilterInput,
} from './triples.request-mapper';

@ApiTags('triples')
@Controller('triples')
export class TriplesController {
  constructor(
    @Inject(TripleService)
    private readonly tripleService: TripleService,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Create a generic OneDB triple',
    description:
      'Slaat een triple generiek op via Triples, valueList en bestaande dt*-tabellen. De kern-API gebruikt bewust geen aparte /specification, /mapping of /data routes, omdat die interpretaties bovenop dezelfde triples horen. Wanneer voor het subject relevante SHACL-shapes beschikbaar zijn, wordt de geprojecteerde subject-graph gevalideerd via een pragmatische SHACL-subset.',
  })
  @ApiCreatedResponse({ type: TripleResponseDto })
  @ApiBadRequestResponse({
    description:
      'Ongeldig datatype, ongeldige waarde, niet-toegestane extra velden of een SHACL-validatiefout binnen de pragmatische validatiesubset.',
  })
  async createTriple(@Body() body: CreateTripleDto): Promise<TripleResponseDto> {
    const createdTriple = await this.tripleService.createTriple(toCreateTripleInput(body));

    return toTripleResponseDto(createdTriple);
  }

  @Post('batch')
  @ApiOperation({
    summary: 'Create generic OneDB triples in batch',
    description:
      'Verwerkt meerdere generieke triples bovenop hetzelfde OneDB-schema. all-or-nothing gebruikt een transactie voor de hele batch, inclusief SHACL-validatie op de uiteindelijke subject-graph per geraakt subject; best-effort verwerkt items afzonderlijk en rapporteert fouten per item zonder extra opslagstructuren.',
  })
  @ApiCreatedResponse({ type: TripleBatchResponseDto })
  @ApiBadRequestResponse({
    description:
      'Ongeldige batchmodus, lege items-lijst, foutieve triple-invoer of een SHACL-validatiefout binnen de pragmatische validatiesubset.',
  })
  async createTripleBatch(@Body() body: CreateTripleBatchDto): Promise<TripleBatchResponseDto> {
    const result = await this.tripleService.createTripleBatch(toCreateTripleBatchInput(body));

    return toTripleBatchResponseDto(result);
  }

  @Post('subjects/search')
  @ApiOperation({
    summary: 'Find generic subject graphs by RDF patterns',
    description:
      'Zoekt subjects die aan alle opgegeven predicate/object-patronen voldoen en levert per subject de volledige expanded graph terug. Dit blijft een generieke RDF-retrieval zonder domeinspecifieke resource- of proceslogica.',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: SubjectGraphCollectionResponseDto })
  @ApiBadRequestResponse({ description: 'Ongeldig patroon, lege objectset of ongeldige limiet.' })
  async findSubjectGraphs(@Body() body: SubjectGraphSearchDto): Promise<SubjectGraphCollectionResponseDto> {
    const input = toSubjectGraphSearchInput(body);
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
  @ApiOperation({
    summary: 'Read one generic OneDB triple',
    description:
      'Leest een triple via Triples en resolveert subject, predicate en object terug naar valueList en de bijbehorende dt*-waarden.',
  })
  @ApiParam({ name: 'tripleId', description: 'Exact Triple.id record.' })
  @ApiOkResponse({ type: TripleResponseDto })
  @ApiNotFoundResponse({ description: 'Triple niet gevonden.' })
  async getTripleById(@Param('tripleId') tripleId: string): Promise<TripleResponseDto> {
    const triple = await this.tripleService.getExpandedTripleById(tripleId);

    return toTripleResponseDto(triple);
  }

  @Get('subjects/:subjectValueListId')
  @ApiOperation({
    summary: 'Read expanded triples for one subject',
    description:
      'Leest generiek alle expanded triples voor exact Ã©Ã©n subject `valueList.id`. Dit is een retrievalpatroon bovenop dezelfde generieke triple-opslag en voegt geen domeinspecifieke viewlogica toe.',
  })
  @ApiParam({ name: 'subjectValueListId', description: 'Exact valueList.id van het subject.' })
  @ApiOkResponse({ type: TripleCollectionResponseDto })
  async getTriplesBySubject(
    @Param('subjectValueListId') subjectValueListId: string,
    @Query() query: ExpandedTripleRetrievalQueryDto,
  ): Promise<TripleCollectionResponseDto> {
    const includeMetadata = resolveIncludeMetadata(query.includeMetadata);
    const items = await this.tripleService.getExpandedTriplesBySubject(
      subjectValueListId,
      includeMetadata,
    );

    return {
      items: items.map((item) => toTripleResponseDto(item)),
      limit: items.length,
      offset: 0,
    };
  }

  @Get('subjects/:subjectValueListId/predicates/:predicateValueListId')
  @ApiOperation({
    summary: 'Read expanded triples for one subject and predicate',
    description:
      'Leest generiek expanded triples voor exact Ã©Ã©n combinatie van subject `valueList.id` en predicate `valueList.id`, zonder de triples inhoudelijk als datasets of schermmodellen te interpreteren.',
  })
  @ApiParam({ name: 'subjectValueListId', description: 'Exact valueList.id van het subject.' })
  @ApiParam({ name: 'predicateValueListId', description: 'Exact valueList.id van het predicate.' })
  @ApiOkResponse({ type: TripleCollectionResponseDto })
  async getTriplesBySubjectAndPredicate(
    @Param('subjectValueListId') subjectValueListId: string,
    @Param('predicateValueListId') predicateValueListId: string,
    @Query() query: ExpandedTripleRetrievalQueryDto,
  ): Promise<TripleCollectionResponseDto> {
    const includeMetadata = resolveIncludeMetadata(query.includeMetadata);
    const items = await this.tripleService.getExpandedTriplesBySubjectAndPredicate(
      subjectValueListId,
      predicateValueListId,
      includeMetadata,
    );

    return {
      items: items.map((item) => toTripleResponseDto(item)),
      limit: items.length,
      offset: 0,
    };
  }

  @Get()
  @ApiOperation({
    summary: 'Query generic OneDB triples',
    description:
      'Filtert triples generiek via Triple.id, valueList.id of exacte semantische waardeparen zoals subjectType+subjectValue, zonder aparte endpointfamilies per interpretatie. Met includeMetadata=false blijft de collectie-respons lichter doordat optionele RDF-metadata niet wordt geexpandeerd.',
  })
  @ApiOkResponse({ type: TripleCollectionResponseDto })
  @ApiBadRequestResponse({ description: 'Ongeldige filtercombinatie of niet-parsebare filterwaarde.' })
  async findTriples(@Query() query: TripleQueryDto): Promise<TripleCollectionResponseDto> {
    const filters = toTripleFilterInput(query);
    const collection = await this.tripleService.findExpandedTriples(filters);

    return {
      items: collection.items.map((item) => toTripleResponseDto(item)),
      limit: filters.limit,
      offset: filters.offset,
      ...(collection.nextCursor ? { nextCursor: collection.nextCursor } : {}),
    };
  }
}

function resolveIncludeMetadata(value: boolean | string | undefined): boolean {
  if (value === undefined) {
    return true;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  return value.trim().toLowerCase() !== 'false';
}
