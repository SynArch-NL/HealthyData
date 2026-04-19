import { Inject, Injectable } from '@nestjs/common';

import {
  inferRdfSemanticsFromStoredValue,
  type RdfTermSemantics,
} from '../../domain/rdf/rdf-term-semantics';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import {
  getTripleComponentMetadataSubjectUri,
  parseRdfTermKindUri,
  RDF_DATATYPE_PREDICATE_URI,
  RDF_TERM_KIND_PREDICATE_URI,
} from '../../infrastructure/onedb-triples/triple-rdf-metadata';
import { rdfDatatypeIriToPrefixed } from '../../domain/rdf/rdf-datatype-registry';
import { ValueLookupService } from '../../infrastructure/onedb-values/value-lookup.service';
import { ValueReadService } from '../../infrastructure/onedb-values/value-read.service';
import { ShapeResolutionService } from './shape-resolution.service';
import { ValidationFailedException } from './validation.exception';
import { ValidationService } from './validation.service';
import { RDF_TYPE_PREDICATE_URI } from './shacl.constants';
import type { ShapeDefinition } from './shape-definition';
import type {
  ShapeValidationResult,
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
export class SubjectShapeValidationService {
  constructor(
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
    @Inject(ValueReadService)
    private readonly valueReadService: ValueReadService,
    @Inject(ValueLookupService)
    private readonly valueLookupService: ValueLookupService,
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
    const graph = await this.readSubjectGraph(subjectValueListId, executor);
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph);

    return shapes.length > 0;
  }

  async validateSubjectAgainstShape(
    subjectValueListId: string,
    shape: ShapeDefinition,
    executor?: QueryExecutor,
  ): Promise<ShapeValidationResult> {
    const graph = await this.readSubjectGraph(subjectValueListId, executor);

    return this.validationService.validateSubjectGraph(graph, shape, {
      hasResourceClass: (objectValueListId, expectedClass) =>
        this.objectHasClass(objectValueListId, expectedClass, executor),
    });
  }

  async validateSubjectAgainstResolvedShapes(
    subjectValueListId: string,
    executor?: QueryExecutor,
  ): Promise<ShapeValidationResult> {
    const graph = await this.readSubjectGraph(subjectValueListId, executor);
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
        this.objectHasClass(objectValueListId, expectedClass, executor),
    });
  }

  async getSubjectValidationGraph(
    subjectValueListId: string,
    executor?: QueryExecutor,
  ): Promise<SubjectValidationGraph> {
    return this.readSubjectGraph(subjectValueListId, executor);
  }

  async assertRelevantShapesForSubject(
    subjectValueListId: string,
    executor?: QueryExecutor,
  ): Promise<void> {
    const graph = await this.readSubjectGraph(subjectValueListId, executor);
    const shapes = await this.shapeResolutionService.findDefinitionsForSubjectGraph(graph);

    if (shapes.length === 0) {
      return;
    }

    const result = await this.validationService.validateSubjectGraphAgainstShapes(graph, shapes, {
      hasResourceClass: (objectValueListId, expectedClass) =>
        this.objectHasClass(objectValueListId, expectedClass, executor),
    });

    if (!result.valid) {
      throw new ValidationFailedException(result);
    }
  }

  private async readSubjectGraph(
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
        ? await this.readTripleComponentMetadata(tripleId, component, storedValue, executor)
        : inferRdfSemanticsFromStoredValue(storedValue);

    return {
      ...storedValue,
      ...semantics,
    };
  }

  private async readTripleComponentMetadata(
    tripleId: string,
    component: 'subject' | 'predicate' | 'object',
    storedValue: ValidationGraphValue | Awaited<ReturnType<ValueReadService['readValue']>>,
    executor: QueryExecutor,
  ): Promise<RdfTermSemantics> {
    const metadataSubjectUri = getTripleComponentMetadataSubjectUri(tripleId, component);
    const metadataSubjectIds = await this.valueLookupService.findMatchingValueListIds(
      {
        type: 'uri',
        value: metadataSubjectUri,
      },
      executor,
    );

    if (metadataSubjectIds.length === 0) {
      return inferRdfSemanticsFromStoredValue(storedValue);
    }

    const rdfTermKindValue = await this.readMetadataObjectUri(
      metadataSubjectIds,
      RDF_TERM_KIND_PREDICATE_URI,
      executor,
    );
    const rdfDatatypeValue = await this.readMetadataObjectUri(
      metadataSubjectIds,
      RDF_DATATYPE_PREDICATE_URI,
      executor,
    );
    const rdfTermType = rdfTermKindValue ? parseRdfTermKindUri(rdfTermKindValue) : undefined;
    const rdfDatatype = rdfDatatypeValue ? rdfDatatypeIriToPrefixed(rdfDatatypeValue) : undefined;

    if (!rdfTermType) {
      return inferRdfSemanticsFromStoredValue(storedValue);
    }

    return {
      rdfTermType,
      ...(rdfDatatype ? { rdfDatatype } : {}),
    };
  }

  private async readMetadataObjectUri(
    subjectValueListIds: string[],
    predicateUri: string,
    executor: QueryExecutor,
  ): Promise<string | undefined> {
    const predicateValueListIds = await this.valueLookupService.findMatchingValueListIds(
      {
        type: 'uri',
        value: predicateUri,
      },
      executor,
    );

    if (predicateValueListIds.length === 0) {
      return undefined;
    }

    const subjectPlaceholders = subjectValueListIds.map((_, index) => `$${index + 1}`);
    const predicatePlaceholders = predicateValueListIds.map(
      (_, index) => `$${subjectValueListIds.length + index + 1}`,
    );
    const result = await executor.query<TripleRow>(
      `SELECT "id", "subjectId", "predicateId", "objectId"
       FROM "Triples"
       WHERE "subjectId" IN (${subjectPlaceholders.join(', ')})
         AND "predicateId" IN (${predicatePlaceholders.join(', ')})
       ORDER BY "id" ASC
       LIMIT 1`,
      [...subjectValueListIds, ...predicateValueListIds],
    );
    const triple = result.rows[0];

    if (!triple) {
      return undefined;
    }

    const objectValue = await this.readValidationValue(String(triple.objectId), executor);

    return typeof objectValue.rawValue === 'string' ? objectValue.rawValue : undefined;
  }

  private async objectHasClass(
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
    const classPlaceholders = classIds.map(
      (_, index) => `$${rdfTypeIds.length + index + 2}`,
    );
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
}
