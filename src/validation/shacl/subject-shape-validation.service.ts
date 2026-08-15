import { Inject, Injectable } from '@nestjs/common';

import type { QueryExecutor } from '../../infrastructure/db/database.service';
import { ShapeResolutionService } from './shape-resolution.service';
import {
  SUBJECT_GRAPH_REPOSITORY,
  type SubjectGraphRepository,
} from './subject-graph.repository';
import { ValidationFailedException } from './validation.exception';
import { ValidationService } from './validation.service';
import type { ShapeDefinition } from './shape-definition';
import type { ShapeValidationResult, SubjectValidationGraph } from './validation.types';

@Injectable()
export class SubjectShapeValidationService {
  constructor(
    @Inject(SUBJECT_GRAPH_REPOSITORY)
    private readonly subjectGraphRepository: SubjectGraphRepository,
    @Inject(ShapeResolutionService)
    private readonly shapeResolutionService: ShapeResolutionService,
    @Inject(ValidationService)
    private readonly validationService: ValidationService,
  ) {}

  async hasRelevantShapeDefinitionsForConcept(targetClass: string): Promise<boolean> {
    const definitions = await this.shapeResolutionService.findDefinitionsForTargetClass(targetClass);

    return definitions.length > 0;
  }

  async hasRelevantShapeDefinitionsForSubject(
    subjectValueListId: string,
    executor?: QueryExecutor,
  ): Promise<boolean> {
    const graph = await this.subjectGraphRepository.readSubjectGraph(subjectValueListId, executor);
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph);

    return shapes.length > 0;
  }

  async validateSubjectAgainstShape(
    subjectValueListId: string,
    shape: ShapeDefinition,
    executor?: QueryExecutor,
  ): Promise<ShapeValidationResult> {
    const graph = await this.subjectGraphRepository.readSubjectGraph(subjectValueListId, executor);

    return this.validationService.validateSubjectGraph(graph, shape, {
      hasResourceClass: (objectValueListId, expectedClass) =>
        this.subjectGraphRepository.hasResourceClass(objectValueListId, expectedClass, executor),
    });
  }

  async validateSubjectAgainstResolvedShapes(
    subjectValueListId: string,
    executor?: QueryExecutor,
  ): Promise<ShapeValidationResult> {
    const graph = await this.subjectGraphRepository.readSubjectGraph(subjectValueListId, executor);
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph);

    if (shapes.length === 0) {
      return {
        valid: true,
        appliedShapeIds: [],
        errors: [],
      };
    }

    return this.validationService.validateSubjectGraphAgainstShapes(graph, shapes, {
      hasResourceClass: (objectValueListId, expectedClass) =>
        this.subjectGraphRepository.hasResourceClass(objectValueListId, expectedClass, executor),
    });
  }

  async getSubjectValidationGraph(
    subjectValueListId: string,
    executor?: QueryExecutor,
  ): Promise<SubjectValidationGraph> {
    return this.subjectGraphRepository.readSubjectGraph(subjectValueListId, executor);
  }

  async assertRelevantShapesForSubject(
    subjectValueListId: string,
    executor?: QueryExecutor,
  ): Promise<void> {
    const graph = await this.subjectGraphRepository.readSubjectGraph(subjectValueListId, executor);
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph);

    if (shapes.length === 0) {
      return;
    }

    const result = await this.validationService.validateSubjectGraphAgainstShapes(graph, shapes, {
      hasResourceClass: (objectValueListId, expectedClass) =>
        this.subjectGraphRepository.hasResourceClass(objectValueListId, expectedClass, executor),
    });

    if (!result.valid) {
      throw new ValidationFailedException(result);
    }
  }

  async assertRelevantShapesForGraph(
    graph: SubjectValidationGraph,
    executor?: QueryExecutor,
  ): Promise<void> {
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph);

    if (shapes.length === 0) {
      return;
    }

    const result = await this.validationService.validateSubjectGraphAgainstShapes(graph, shapes, {
      hasResourceClass: (objectValueListId, expectedClass) =>
        this.subjectGraphRepository.hasResourceClass(objectValueListId, expectedClass, executor),
    });

    if (!result.valid) {
      throw new ValidationFailedException(result);
    }
  }
}
