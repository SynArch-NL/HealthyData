import { Inject, Injectable } from '@nestjs/common';
import { CoreValidationService } from './core-validation.service';

import type { QueryExecutor } from '../../infrastructure/db/database.service';
import { getSubjectClassIris, ShapeResolutionService } from './shape-resolution.service';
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
    @Inject(CoreValidationService) private readonly core?: CoreValidationService,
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
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph, executor);

    return shapes.length > 0;
  }

  async validateSubjectAgainstShape(
    subjectValueListId: string,
    shape: ShapeDefinition,
    executor?: QueryExecutor,
  ): Promise<ShapeValidationResult> {
    const core = this.core;
    if (core) {
      return this.auditUnderLock(core, subjectValueListId, async (audit) => {
        const graph = await this.subjectGraphRepository.readSubjectGraph(subjectValueListId, audit);
        return core.explicit(String(graph.subject.rawValue), shape, audit);
      });
    }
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
    const core = this.core;
    if (core) {
      return this.auditUnderLock(core, subjectValueListId, async (audit) => {
        const graph = await this.subjectGraphRepository.readSubjectGraph(subjectValueListId, audit);
        return core.resolved(String(graph.subject.rawValue), audit);
      });
    }
    const graph = await this.subjectGraphRepository.readSubjectGraph(subjectValueListId, executor);
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph, executor);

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

  /**
   * The legacy subject routes read the whole store and validate it, as an audit does, so they take the
   * validation lock for it: a write then waits for them at most DB_LOCK_TIMEOUT_MS instead of without a
   * limit in the validator's queue (#165). An unknown subject answers 404 before the lock is waited
   * for; the graph is read again under it. A caller must not hold the lock already: the in-process
   * queue of the lock would make it wait for itself until DB_LOCK_TIMEOUT_MS.
   */
  private async auditUnderLock<T>(core: CoreValidationService, subjectValueListId: string, audit: (executor: QueryExecutor) => Promise<T>): Promise<T> {
    await this.subjectGraphRepository.readSubjectGraph(subjectValueListId);
    return core.underValidationLock(audit);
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
    if (this.core) return this.core.assertDatabase(executor);
    const graph = await this.subjectGraphRepository.readSubjectGraph(subjectValueListId, executor);
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph, executor);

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
    await this.assertRelevantShapesForGraphs([graph], executor);
  }

  async assertRelevantShapesForGraphs(
    graphs: readonly SubjectValidationGraph[],
    executor?: QueryExecutor,
  ): Promise<void> {
    if (this.core) return this.core.assertDatabase(executor);
    if (graphs.length === 0) {
      return;
    }

    const definitions = await this.shapeResolutionService.getDefinitions(executor);
    const resourceClassResults = new Map<string, Promise<boolean>>();

    for (const graph of graphs) {
      const subjectClasses = new Set(getSubjectClassIris(graph));
      const shapes = definitions.filter((definition) => subjectClasses.has(definition.targetClass));

      if (shapes.length === 0) {
        continue;
      }

      const result = await this.validationService.validateSubjectGraphAgainstShapes(graph, shapes, {
        hasResourceClass: (objectValueListId, expectedClass) => {
          const key = `${objectValueListId}\u0000${expectedClass}`;
          const cached = resourceClassResults.get(key);
          if (cached) {
            return cached;
          }
          const resolved = this.subjectGraphRepository.hasResourceClass(objectValueListId, expectedClass, executor);
          resourceClassResults.set(key, resolved);
          return resolved;
        },
      });

      if (!result.valid) {
        throw new ValidationFailedException(result);
      }
    }
  }
}
