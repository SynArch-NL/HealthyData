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

@ApiTags('validation')
@Controller('validation')
export class ValidationController {
  constructor(
    @Inject(SubjectShapeValidationService)
    private readonly subjectShapeValidationService: SubjectShapeValidationService,
    @Inject(ShapeResolutionService)
    private readonly shapeResolutionService: ShapeResolutionService,
  ) {}

  @Post('subjects/:subjectValueListId')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Validate a subject graph against an explicit shape definition',
    description:
      'Valideert een bestaand subject generiek tegen een expliciet aangeleverde pragmatische SHACL-shape. De kern-API behandelt de shape als generieke validatie-invoer en hard-codeert geen domeinmapping.',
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
      'Valideert een bestaand subject generiek tegen relevante shapes die via de ShapeRepository zijn geresolved. De repository kan shapes uit code/config leveren en is voorbereid op dynamische shape-opslag als triples.',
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
          }
        : {}),
    };
  }
}
