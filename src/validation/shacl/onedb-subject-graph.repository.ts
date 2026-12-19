import { Inject, Injectable } from '@nestjs/common';

import { inferRdfSemanticsFromStoredValue } from '../../infrastructure/onedb-values/stored-value-semantics';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import { ValueReadService } from '../../infrastructure/onedb-values/value-read.service';
import type { SubjectGraphRepository } from './subject-graph.repository';
import type {
  SubjectValidationGraph,
  ValidationGraphTriple,
  ValidationGraphValue,
} from './validation.types';

interface TripleRow {
  id: string | number | bigint;
  subjectId: string | number | bigint;
  predicateId: string | number | bigint;
  objectId: string | number | bigint;
}

@Injectable()
export class OneDbSubjectGraphRepository implements SubjectGraphRepository {
  constructor(
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
    @Inject(ValueReadService)
    private readonly valueReadService: ValueReadService,
  ) {}

  async readSubjectGraph(
    subjectValueListId: string,
    executor: QueryExecutor = this.databaseService,
  ): Promise<SubjectValidationGraph> {
    const subject = await this.readValidationValue(subjectValueListId, executor);
    const result = await executor.query<TripleRow>(
      'SELECT "id", "subjectId", "predicateId", "objectId" FROM "Triples" WHERE "subjectId" = $1 ORDER BY "id" ASC',
      [subjectValueListId],
    );
    const triples: ValidationGraphTriple[] = [];

    for (const row of result.rows) {
      triples.push(await this.expandTripleRow(row, executor));
    }

    return {
      subjectValueListId,
      subject,
      triples,
    };
  }

  private async expandTripleRow(
    row: TripleRow,
    executor: QueryExecutor,
  ): Promise<ValidationGraphTriple> {
    const tripleId = String(row.id);
    const subject = await this.readValidationValue(String(row.subjectId), executor);
    const predicate = await this.readValidationValue(String(row.predicateId), executor);
    const object = await this.readValidationValue(String(row.objectId), executor);

    return {
      tripleId,
      subjectValueListId: String(row.subjectId),
      predicateValueListId: String(row.predicateId),
      objectValueListId: String(row.objectId),
      subject,
      predicate,
      object,
    };
  }

  private async readValidationValue(
    valueListId: string,
    executor: QueryExecutor,
  ): Promise<ValidationGraphValue> {
    const storedValue = await this.valueReadService.readValue(valueListId, executor);

    return {
      ...storedValue,
      ...inferRdfSemanticsFromStoredValue(storedValue),
    };
  }
}
