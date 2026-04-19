import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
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
  TripleBatchResponseDto,
  TripleCollectionResponseDto,
  TripleQueryDto,
  TripleResponseDto,
  toTripleBatchResponseDto,
  toTripleResponseDto,
} from './triples.contracts';
import { toCreateTripleBatchInput, toCreateTripleInput, toTripleFilterInput } from './triples.request-mapper';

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
