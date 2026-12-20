import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { clientFields } from '../../auth/audit.interceptor';
import { scopeRequiredMessage } from '../../config/auth.config';
import { writeRefusalLine } from '../../auth/client-authenticator';
import { currentRequestClient } from '../../common/request-context';
import { RequireScopes } from '../../auth/require-scopes.decorator';
import { CoreDatasetRepository } from '../../validation/shacl/core-dataset';
import { ShapeResolutionService } from '../../validation/shacl/shape-resolution.service';
import { SubjectShapeValidationService } from '../../validation/shacl/subject-shape-validation.service';
import {
  ResolvedShapeCollectionResponseDto,
  ResolvedShapeQueryDto,
  ShapeValidationResponseDto,
  ValidateSubjectAgainstShapeDto,
  toShapeValidationResponseDto,
} from './validation.contracts';
import { APP_CONFIG } from '../../config/config.constants';
import type { AppConfig } from '../../config/env.schema';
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
    @Inject(CoreDatasetRepository) private readonly datasets: CoreDatasetRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('capabilities')
  @RequireScopes('validation:read')
  @ApiOperation({
    summary: 'Report the SHACL validation engine, profile and limits',
    description:
      'Returns the engine and its version, the supported profile, the unsupported features, whether incremental validation is on (incrementalValidation), the runtime limits (mutationTimeoutMs, auditTimeoutMs, maxDataTriples, maxReportResults, workerMaxOldGenerationMb), and whether the stored shapes let a write validate incrementally, as this instance last read them (storedShapes: validation is incremental, full or unknown, with a reason when it is not incremental).',
  })
  @ApiOkResponse({
    description:
      'The validation engine, profile, unsupported features, limits and the state of the stored shapes.',
  })
  async capabilities() {
    return { ...this.core.capabilities(), storedShapes: await this.core.storedShapes() };
  }

  @Post('dataset')
  @RequireScopes('validation:audit')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Audit the complete stored dataset',
    description:
      'Validates the complete stored dataset against the stored shapes without changing anything, for example after SQL writes outside the API or after a shape change.',
  })
  @ApiOkResponse({
    type: ShapeValidationResponseDto,
    description: 'The validation report of the complete stored dataset.',
  })
  async audit(): Promise<ShapeValidationResponseDto> {
    return toShapeValidationResponseDto(await this.core.audit());
  }

  @Post('subjects/:subjectValueListId')
  @RequireScopes('validation:audit')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Validate a subject graph against an explicit shape definition',
    description:
      'Legacy JSON shape adapter to the same SHACL Core engine: the shape is applied to this subject as sh:targetNode. Complete Core constructs use stored RDF shapes.',
  })
  @ApiParam({ name: 'subjectValueListId', description: 'Exact valueList.id of the subject.' })
  @ApiOkResponse({ type: ShapeValidationResponseDto })
  @ApiBadRequestResponse({
    description:
      'Invalid shape definition, or input that the legacy JSON shape format does not support.',
  })
  async validateSubjectAgainstShape(
    @Param('subjectValueListId') subjectValueListId: string,
    @Body() body: ValidateSubjectAgainstShapeDto,
  ): Promise<ShapeValidationResponseDto> {
    const result = await this.subjectShapeValidationService.validateSubjectAgainstShape(
      subjectValueListId,
      toShapeDefinition(body.shape, {
        maxProperties: this.config.VALIDATION_SHAPE_MAX_PROPERTIES,
        maxInValues: this.config.VALIDATION_SHAPE_MAX_IN_VALUES,
      }),
    );

    return toShapeValidationResponseDto(result);
  }

  @Post('subjects/:subjectValueListId/resolved')
  @RequireScopes('validation:audit')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Validate a subject graph against resolved shapes',
    description:
      'Validates the complete OneDB graph with stored RDF shapes and returns the results for this subject.',
  })
  @ApiParam({ name: 'subjectValueListId', description: 'Exact valueList.id of the subject.' })
  @ApiOkResponse({ type: ShapeValidationResponseDto })
  async validateSubjectAgainstResolvedShapes(
    @Param('subjectValueListId') subjectValueListId: string,
  ): Promise<ShapeValidationResponseDto> {
    const result =
      await this.subjectShapeValidationService.validateSubjectAgainstResolvedShapes(
        subjectValueListId,
      );

    return toShapeValidationResponseDto(result);
  }

  @Get('subjects/:subjectValueListId/shapes')
  @RequireScopes('validation:read')
  @ApiOperation({
    summary: 'Resolve relevant shapes for a subject graph',
    description:
      'Legacy adapter. Returns summaries, in the JSON shape format, of the stored shapes whose sh:targetClass matches an rdf:type of the subject. The summaries are not the validation source; with includeGraph=true the response also contains the subject graph and the complete stored shape graph (shapeTriples), and the client needs triples:read as well, since the subject graph holds data.',
  })
  @ApiParam({ name: 'subjectValueListId', description: 'Exact valueList.id of the subject.' })
  @ApiOkResponse({ type: ResolvedShapeCollectionResponseDto })
  async getResolvedShapesForSubject(
    @Param('subjectValueListId') subjectValueListId: string,
    @Query() query: ResolvedShapeQueryDto,
    @Req() request: FastifyRequest,
  ): Promise<ResolvedShapeCollectionResponseDto> {
    // The subject graph is data: validation:read alone does not read it. Refused as the guard
    // refuses a missing scope, with a refusal line in the audit log.
    const client = currentRequestClient();
    if (query.includeGraph && !client?.scopes.has('triples:read')) {
      writeRefusalLine(request, 403, {
        reason: 'missing triples:read',
        ...(client ? clientFields(client) : {}),
        ...(client?.onBehalfOf !== undefined ? { onBehalfOf: client.onBehalfOf } : {}),
      });
      throw new ForbiddenException(scopeRequiredMessage('triples:read'));
    }
    const graph =
      await this.subjectShapeValidationService.getSubjectValidationGraph(subjectValueListId);
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph);
    // Read, not validated: a full validation only to learn the shape triples would queue in the
    // worker ahead of every write.
    const shapeTriples = query.includeGraph
      ? await this.datasets.readShapeTriples(this.core.config.SHACL_MAX_DATA_TRIPLES)
      : undefined;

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
            shapeTriples: shapeTriples ?? [],
          }
        : {}),
    };
  }
}
