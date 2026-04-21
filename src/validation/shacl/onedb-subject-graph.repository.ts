import { Inject, Injectable } from '@nestjs/common';

import {
  inferRdfSemanticsFromStoredValue,
} from '../../domain/rdf/rdf-term-semantics';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import { resolveTripleComponentSemantics } from '../../infrastructure/onedb-triples/triple-rdf-semantics.util';
import { ValueLookupService } from '../../infrastructure/onedb-values/value-lookup.service';
import { ValueReadService } from '../../infrastructure/onedb-values/value-read.service';
import { RDF_TYPE_PREDICATE_URI } from './shacl.constants';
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
    @Inject(ValueLookupService)
    private readonly valueLookupService: ValueLookupService,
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

  async hasResourceClass(
    objectValueListId: string,
    expectedClass: string,
    executor: QueryExecutor = this.databaseService,
  ): Promise<boolean> {
    const rdfTypeIds = await this.valueLookupService.findMatchingValueListIds(
      { type: 'uri', value: RDF_TYPE_PREDICATE_URI },
      executor,
    );
    const classIds = await this.valueLookupService.findMatchingValueListIds(
      { type: 'uri', value: expectedClass },
      executor,
    );

    if (rdfTypeIds.length === 0 || classIds.length === 0) {
      return false;
    }

    const rdfTypePlaceholders = rdfTypeIds.map((_, index) => `$${index + 2}`);
    const classPlaceholders = classIds.map((_, index) => `$${rdfTypeIds.length + index + 2}`);
    const result = await executor.query<{ present: number }>(
      `SELECT 1 AS "present"
       FROM "Triples"
       WHERE "subjectId" = $1
         AND "predicateId" IN (${rdfTypePlaceholders.join(', ')})
         AND "objectId" IN (${classPlaceholders.join(', ')})
       LIMIT 1`,
      [objectValueListId, ...rdfTypeIds, ...classIds],
    );

    return (result.rowCount ?? 0) > 0;
  }

  private async expandTripleRow(
    row: TripleRow,
    executor: QueryExecutor,
  ): Promise<ValidationGraphTriple> {
    const tripleId = String(row.id);
    const subject = await this.readValidationValue(
      String(row.subjectId),
      executor,
      tripleId,
      'subject',
    );
    const predicate = await this.readValidationValue(
      String(row.predicateId),
      executor,
      tripleId,
      'predicate',
    );
    const object = await this.readValidationValue(
      String(row.objectId),
      executor,
      tripleId,
      'object',
    );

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
    tripleId?: string,
    component?: 'subject' | 'predicate' | 'object',
  ): Promise<ValidationGraphValue> {
    const storedValue = await this.valueReadService.readValue(valueListId, executor);
    const semantics =
      tripleId && component
        ? await resolveTripleComponentSemantics({
            executor,
            tripleId,
            component,
            storedValue,
            valueLookupService: this.valueLookupService,
            valueReadService: this.valueReadService,
          })
        : inferRdfSemanticsFromStoredValue(storedValue);

    return {
      ...storedValue,
      ...semantics,
    };
  }
}
