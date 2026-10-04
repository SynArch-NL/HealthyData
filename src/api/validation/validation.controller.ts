import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { ShapeResolutionService } from '../../validation/shacl/shape-resolution.service';
import { SubjectShapeValidationService } from '../../validation/shacl/subject-shape-validation.service';
import {
  ResolvedShapeCollectionResponseDto,
  ResolvedShapeQueryDto,
  ShapeValidationResponseDto,
  ValidateSubjectAgainstShapeDto,
  toShapeValidationResponseDto,
} from './validation.contracts';
import { toShapeDefinition } from './validation.request-mapper';
import { CoreValidationService } from '../../validation/shacl/core-validation.service';

@ApiTags('validation')
@Controller('validation')
export class ValidationController {
  constructor(
    @Inject(SubjectShapeValidationService)
    private readonly subjectShapeValidationService: SubjectShapeValidationService,
    @Inject(ShapeResolutionService)
    private readonly shapeResolutionService: ShapeResolutionService,
    @Inject(CoreValidationService) private readonly core: CoreValidationService,
  ) {}

  @Get('capabilities')
  capabilities() { return this.core.capabilities(); }

  @Post('dataset')
  @HttpCode(200)
  audit() { return this.core.audit(); }

  @Post('subjects/:subjectValueListId')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Validate a subject graph against an explicit shape definition',
    description:
      'Legacy JSON-shape adapter naar dezelfde SHACL Core-engine. Voor volledige Core-constructies worden opgeslagen RDF-shapes gebruikt.',
  })
  @ApiParam({ name: 'subjectValueListId', description: 'Exact valueList.id van het subject.' })
  @ApiOkResponse({ type: ShapeValidationResponseDto })
  @ApiBadRequestResponse({
    description:
      'Ongeldige shape-definitie, onbestaand subject of validatie-invoer buiten de ondersteunde pragmatische SHACL-subset.',
  })
  async validateSubjectAgainstShape(
    @Param('subjectValueListId') subjectValueListId: string,
    @Body() body: ValidateSubjectAgainstShapeDto,
  ): Promise<ShapeValidationResponseDto> {
    const result = await this.subjectShapeValidationService.validateSubjectAgainstShape(
      subjectValueListId,
      toShapeDefinition(body.shape),
    );

    return toShapeValidationResponseDto(result);
  }

  @Post('subjects/:subjectValueListId/resolved')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Validate a subject graph against resolved shapes',
    description:
      'Valideert de volledige OneDB-graph met opgeslagen RDF-shapes en retourneert de resultaten voor dit subject.',
  })
  @ApiParam({ name: 'subjectValueListId', description: 'Exact valueList.id van het subject.' })
  @ApiOkResponse({ type: ShapeValidationResponseDto })
  async validateSubjectAgainstResolvedShapes(
    @Param('subjectValueListId') subjectValueListId: string,
  ): Promise<ShapeValidationResponseDto> {
    const result = await this.subjectShapeValidationService.validateSubjectAgainstResolvedShapes(
      subjectValueListId,
    );

    return toShapeValidationResponseDto(result);
  }

  @Get('subjects/:subjectValueListId/shapes')
  @ApiOperation({
    summary: 'Resolve relevant shapes for a subject graph',
    description:
      'Geeft de generiek geresolveerde shapes terug voor een subject op basis van de huidige subject-graph. Dit maakt de architectuur inspecteerbaar zonder domeinspecifieke compositielogica toe te voegen.',
  })
  @ApiParam({ name: 'subjectValueListId', description: 'Exact valueList.id van het subject.' })
  @ApiOkResponse({ type: ResolvedShapeCollectionResponseDto })
  async getResolvedShapesForSubject(
    @Param('subjectValueListId') subjectValueListId: string,
    @Query() query: ResolvedShapeQueryDto,
  ): Promise<ResolvedShapeCollectionResponseDto> {
    const graph = await this.subjectShapeValidationService.getSubjectValidationGraph(subjectValueListId);
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph);
    const complete = query.includeGraph ? await this.core.inspectShapes() : undefined;

    return {
      shapes: shapes.map((shape) => ({
        id: shape.id,
        targetClass: shape.targetClass,
        source: shape.source ?? 'code',
        ...(shape.description ? { description: shape.description } : {}),
        properties: shape.properties.map((property) => ({ ...property })),
      })),
      ...(query.includeGraph
        ? {
            subject: { ...graph.subject },
            triples: graph.triples.map((triple) => ({
              tripleId: triple.tripleId,
              subjectValueListId: triple.subjectValueListId,
              predicateValueListId: triple.predicateValueListId,
              objectValueListId: triple.objectValueListId,
              subject: { ...triple.subject },
              predicate: { ...triple.predicate },
              object: { ...triple.object },
            })),
            shapeTriples: complete?.shapeTriples ?? [],
          }
        : {}),
    };
  }
}
