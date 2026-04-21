import type { QueryExecutor } from '../../infrastructure/db/database.service';
import type { SubjectValidationGraph } from './validation.types';

export interface SubjectGraphRepository {
  readSubjectGraph(
    subjectValueListId: string,
    executor?: QueryExecutor,
  ): Promise<SubjectValidationGraph>;
  hasResourceClass(
    objectValueListId: string,
    expectedClass: string,
    executor?: QueryExecutor,
  ): Promise<boolean>;
}

export const SUBJECT_GRAPH_REPOSITORY = Symbol('SUBJECT_GRAPH_REPOSITORY');
