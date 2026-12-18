import { Inject, Injectable } from '@nestjs/common';

import type { QueryExecutor } from '../../infrastructure/db/database.service';
import { CoreValidationService } from './core-validation.service';
import type { ShapeDefinition } from './shape-definition';
import { SUBJECT_GRAPH_REPOSITORY, type SubjectGraphRepository } from './subject-graph.repository';
import type { ShapeValidationResult, SubjectValidationGraph } from './validation.types';

/**
 * The legacy subject routes: they read the subject's graph and take their verdict from
 * `CoreValidationService`.
 */
@Injectable()
export class SubjectShapeValidationService {
  constructor(
    @Inject(SUBJECT_GRAPH_REPOSITORY)
    private readonly subjectGraphRepository: SubjectGraphRepository,
    @Inject(CoreValidationService)
    private readonly core: CoreValidationService,
  ) {}

  async validateSubjectAgainstShape(
    subjectValueListId: string,
    shape: ShapeDefinition,
  ): Promise<ShapeValidationResult> {
    return this.auditUnderLock(subjectValueListId, (subject, executor) =>
      this.core.explicit(subject, shape, executor),
    );
  }

  async validateSubjectAgainstResolvedShapes(
    subjectValueListId: string,
  ): Promise<ShapeValidationResult> {
    return this.auditUnderLock(subjectValueListId, (subject, executor) =>
      this.core.resolved(subject, executor),
    );
  }

  async getSubjectValidationGraph(subjectValueListId: string): Promise<SubjectValidationGraph> {
    return this.subjectGraphRepository.readSubjectGraph(subjectValueListId);
  }

  /**
   * The legacy subject routes read the whole store and validate it, as an audit does, so they take
   * the validation lock for it: a write then waits for them at most DB_LOCK_TIMEOUT_MS instead of
   * without a limit in the validator's queue (#165). An unknown subject answers 404 before the lock
   * is waited for; the graph is read again under it. A caller must not hold the lock already: the
   * in-process queue of the lock would make it wait for itself until DB_LOCK_TIMEOUT_MS.
   */
  private async auditUnderLock(
    subjectValueListId: string,
    audit: (subject: string, executor: QueryExecutor) => Promise<ShapeValidationResult>,
  ): Promise<ShapeValidationResult> {
    await this.subjectGraphRepository.readSubjectGraph(subjectValueListId);
    return this.core.underValidationLock(async (executor) => {
      const graph = await this.subjectGraphRepository.readSubjectGraph(
        subjectValueListId,
        executor,
      );
      return audit(String(graph.subject.rawValue), executor);
    });
  }
}
