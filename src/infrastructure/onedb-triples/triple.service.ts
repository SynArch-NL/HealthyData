import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';

import { scopeRequiredMessage } from '../../auth/auth.config';
import { currentRequestClient } from '../../auth/request-context';
import { buildRdfTerm } from '../../domain/rdf/rdf-term-renderer';
import {
  defaultRdfSemanticsForDatatype,
} from '../../domain/rdf/rdf-term-semantics';
import {
  toHttpErrorSummary,
  toHttpExceptionFromSummary,
} from '../../common/errors/http-error.util';
import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { resolveOneDbWriteMapping } from '../onedb-values/one-db-value.mapping';
import type { ValueStorageInput } from '../onedb-values/one-db-value.types';
import { ValueLookupService } from '../onedb-values/value-lookup.service';
import { ValueReadService } from '../onedb-values/value-read.service';
import { ValueStorageService } from '../onedb-values/value-storage.service';
import { SubjectShapeValidationService } from '../../validation/shacl/subject-shape-validation.service';
import type { SubjectValidationGraph, ValidationGraphTriple, ValidationGraphValue } from '../../validation/shacl/validation.types';
import { TripleRepository } from './triple.repository';
import { resolveTripleComponentSemantics } from './triple-rdf-semantics.util';
import { validationLock, inputTriple, stateHash, type CoreTriple } from '../../validation/shacl/core-dataset';
import { CoreValidationService } from '../../validation/shacl/core-validation.service';
import { containsShapeTriples, listNodeSubjects } from '../../validation/shacl/core-read-patterns';
import { ValidationFailedException } from '../../validation/shacl/validation.exception';
import { getTripleComponentMetadataSubjectUri, RDF_TERM_KIND_PREDICATE_URI, RDF_DATATYPE_PREDICATE_URI, getRdfTermKindUri, isReservedMetadataTriple, RESERVED_NAMESPACE_MESSAGE } from './triple-rdf-metadata';
import { inferRdfSemanticsFromStoredValue } from '../../domain/rdf/rdf-term-semantics';
import { rdfDatatypeToIri } from '../../domain/rdf/rdf-datatype-registry';
import type {
  TripleBatchCreateRequest,
  TripleBatchCreateResult,
  TripleBatchItemError,
  TripleBatchPreparedFailureItem,
  TripleBatchPreparedItem,
  TripleBatchPreparedSuccessItem,
  TripleBatchResultFailureItem,
  TripleBatchResultSuccessItem,
  TripleCreateInput,
  TripleFilterInput,
  TripleRepositorySubjectGraphPattern,
  TripleSubjectGraphSearchInput,
  ExpandedTriple,
  ExpandedTripleCollection,
  ExpandedTripleValue,
  TripleRawDatatypes,
  TripleRawDatatype,
  TripleRawValue,
  TripleValueInput,
  TripleRecord,
} from './triple.types';

// Expanding a triple with its RDF metadata takes several queries per triple. A page is expanded in
// chunks of this many triples, so a large page never queues more of them at once on the pool than
// a page of the earlier maximum of 100 triples did.
const METADATA_EXPANSION_CHUNK = 100;

@Injectable()
export class TripleService {
  constructor(
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
    @Inject(TripleRepository)
    private readonly tripleRepository: TripleRepository,
    @Inject(ValueStorageService)
    private readonly valueStorageService: ValueStorageService,
    @Inject(ValueLookupService)
    private readonly valueLookupService: ValueLookupService,
    @Inject(ValueReadService)
    private readonly valueReadService: ValueReadService,
    @Inject(SubjectShapeValidationService)
    private readonly subjectShapeValidationService: SubjectShapeValidationService,
    @Inject(CoreValidationService) private readonly core?: CoreValidationService,
  ) {}

  async mutateTriples(request: {deleteTripleIds:string[];insert:TripleCreateInput[];expectedStateHash?:string;dryRun:boolean}) {
    if (!this.core) throw new InternalServerErrorException('Core validator unavailable');
    const core = this.core;
    assertNotReserved(request.insert);
    return this.databaseService.transaction(async executor => {
      await executor.query(validationLock);
      // With incremental validation, only the triples that the change touches are read: the deleted
      // ones and the graphs of the touched subjects. Otherwise the whole dataset, once.
      const before = core.config.SHACL_INCREMENTAL_VALIDATION ? undefined : await core.datasets.read(executor,core.config.SHACL_MAX_DATA_TRIPLES);
      const deleted = new Set(request.deleteTripleIds);
      const deletedTriples = before ? before.filter(t => deleted.has(t.id)) : await core.datasets.readByIds(executor,[...deleted]);
      if (deleted.size !== request.deleteTripleIds.length || deletedTriples.length !== deleted.size) throw new ConflictException('Deleted triples are missing or duplicated');
      const inserts = request.insert.map((input,index) => inputTriple(input,'pending-'+index));
      // Annotation triples go only with the triple they annotate.
      if (deletedTriples.some(triple => isReservedMetadataTriple(triple.subject.value, triple.predicate.value))) throw new BadRequestException(RESERVED_NAMESPACE_MESSAGE);
      await this.assertShapeScope(executor, inserts, deletedTriples);
      const subjects = [...deletedTriples.map(t => t.subject.value), ...inserts.map(t => t.subject.value)];
      const reader = core.datasets.reader(executor);
      const hash = stateHash(before ?? await reader.triplesOfSubjects([...new Set(subjects)]),subjects);
      if (request.expectedStateHash && request.expectedStateHash !== hash) throw new ConflictException('Touched subject graphs have changed');
      if (!request.dryRun && !request.expectedStateHash) throw new BadRequestException('expectedStateHash is required; obtain it with dryRun first');
      const counts = {dryRun:request.dryRun,expectedStateHash:hash,deletedCount:deleted.size,insertedCount:inserts.length};
      if (request.dryRun) {
        return {...counts,validation:await core.validatePlanned(executor,{deleted:deletedTriples,inserted:inserts},before)};
      }
      if (deleted.size) {
        await executor.query('DELETE FROM "Triples" WHERE "id" = ANY($1::bigint[])',[request.deleteTripleIds]);
        const annotations = new Set(request.deleteTripleIds.flatMap(id => ['subject','predicate','object'].map(component => getTripleComponentMetadataSubjectUri(id,component as 'subject'|'predicate'|'object'))));
        const annotationTriples = before ? before.filter(triple => annotations.has(triple.subject.value)) : await reader.triplesOfSubjects([...annotations]);
        const annotationIds = annotationTriples.map(triple => triple.id);
        if (annotationIds.length) await executor.query('DELETE FROM "Triples" WHERE "id" = ANY($1::bigint[])',[annotationIds]);
      }
      const valueCache = new Map<string,string>();
      const insertedIds: string[] = [];
      for (const input of request.insert) insertedIds.push((await this.createTripleInTransaction(input,executor,valueCache)).tripleId);
      // A commit validates once: the dataset as written, inside the transaction. A violation throws,
      // which rolls the whole transaction back.
      const validation = await core.assertWritten(executor,async () => ({deleted:deletedTriples,inserted:await core.datasets.readByIds(executor,insertedIds)}));
      return {...counts,validation};
    });
  }

  async createTriple(input: TripleCreateInput): Promise<ExpandedTriple> {
    return this.createTripleFromInputs(input);
  }

  async createTripleBatch(input: TripleBatchCreateRequest): Promise<TripleBatchCreateResult> {
    // An item in the reserved annotation namespace is invalid input: it fails an all-or-nothing
    // batch with 400, and fails on its own in a best-effort batch.
    const items = input.items.map((item): TripleBatchPreparedItem =>
      !isPreparedBatchFailure(item) && isReservedInput(item.input) ? { error: { statusCode: 400, message: RESERVED_NAMESPACE_MESSAGE } } : item);

    if (input.mode === 'all-or-nothing') {
      return this.createAllOrNothingBatch(items, input.includeItems ?? true);
    }

    return this.createBestEffortBatch(items, input.includeItems ?? true);
  }

  async createTripleFromRawValues(
    subject: TripleRawValue,
    predicate: TripleRawValue,
    object: TripleRawValue,
    theirDatatypes: TripleRawDatatypes,
  ): Promise<ExpandedTriple> {
    return this.createTripleFromInputs({
      subject: createDefaultTripleValueInput(theirDatatypes.subject, subject),
      predicate: createDefaultTripleValueInput(theirDatatypes.predicate, predicate),
      object: createDefaultTripleValueInput(theirDatatypes.object, object),
    });
  }

  async getExpandedTriplesBySubject(
    subjectValueListIdInput: string | number | bigint,
    includeMetadata = true,
  ): Promise<ExpandedTriple[]> {
    const triples = await this.tripleRepository.findBySubject(subjectValueListIdInput);

    return Promise.all(triples.map((triple) => this.expandTriple(triple, includeMetadata)));
  }

  async getExpandedTriplesBySubjectAndPredicate(
    subjectValueListIdInput: string | number | bigint,
    predicateValueListIdInput: string | number | bigint,
    includeMetadata = true,
  ): Promise<ExpandedTriple[]> {
    const triples = await this.tripleRepository.findBySubjectAndPredicate(
      subjectValueListIdInput,
      predicateValueListIdInput,
    );

    return Promise.all(triples.map((triple) => this.expandTriple(triple, includeMetadata)));
  }

  async getExpandedTripleById(tripleIdInput: string | number | bigint): Promise<ExpandedTriple> {
    const triple = await this.tripleRepository.findTripleById(tripleIdInput);

    if (!triple) {
      throw new NotFoundException(`Triple ${tripleIdInput} was not found`);
    }

    return this.expandTriple(triple);
  }

  async findExpandedTriples(filters: TripleFilterInput): Promise<ExpandedTripleCollection> {
    const subjectValueListIds = await this.resolveValueListFilter(
      filters.subjectValueListId,
      filters.subject,
      'subject',
    );
    const predicateValueListIds = await this.resolveValueListFilter(
      filters.predicateValueListId,
      filters.predicate,
      'predicate',
    );
    const objectValueListIds = await this.resolveValueListFilter(
      filters.objectValueListId,
      filters.object,
      'object',
    );

    if (
      isEmptyFilter(subjectValueListIds) ||
      isEmptyFilter(predicateValueListIds) ||
      isEmptyFilter(objectValueListIds)
    ) {
      return { items: [] };
    }

    const shouldResolveNextCursor = filters.cursor !== undefined || filters.offset === 0;
    const repositoryLimit = shouldResolveNextCursor ? filters.limit + 1 : filters.limit;
    const triples = await this.tripleRepository.findByFilters({
      ...(filters.tripleId ? { tripleId: filters.tripleId } : {}),
      ...(subjectValueListIds ? { subjectValueListIds } : {}),
      ...(predicateValueListIds ? { predicateValueListIds } : {}),
      ...(objectValueListIds ? { objectValueListIds } : {}),
      ...(filters.cursor ? { cursor: filters.cursor } : {}),
      limit: repositoryLimit,
      offset: filters.offset,
    });

    const hasMore = shouldResolveNextCursor && triples.length > filters.limit;
    const pageTriples = hasMore ? triples.slice(0, filters.limit) : triples;
    const items = filters.includeMetadata
      ? await this.expandTriplesWithMetadata(pageTriples)
      : await this.expandTriplesWithoutMetadata(pageTriples);

    if (hasMore && pageTriples.length > 0) {
      return {
        items,
        nextCursor: pageTriples[pageTriples.length - 1]!.id,
      };
    }

    return { items };
  }

  async findExpandedSubjectGraphs(input: TripleSubjectGraphSearchInput): Promise<{
    items: SubjectValidationGraph[];
    nextCursor?: string;
  }> {
    const patterns = await Promise.all(input.patterns.map(async (pattern) => {
      const predicateValueListIds = await this.resolveValueListFilter(undefined, pattern.predicate, 'predicate') ?? [];
      const objectValueListIds = uniqueValueListIds((await Promise.all(
        pattern.objects.map(async (object) => (await this.resolveValueListFilter(undefined, object, 'object')) ?? []),
      )).flat());

      if (predicateValueListIds.length === 0 || objectValueListIds.length === 0) {
        return undefined;
      }

      return {
        predicateValueListIds,
        objectValueListIds,
      } satisfies TripleRepositorySubjectGraphPattern;
    }));

    if (patterns.some((pattern) => pattern === undefined)) {
      return { items: [] };
    }

    const subjectValueListIds = await this.tripleRepository.findSubjectIdsMatchingPatterns(
      patterns as TripleRepositorySubjectGraphPattern[],
      input.limit + 1,
      input.cursor,
    );
    const hasMore = subjectValueListIds.length > input.limit;
    const pageSubjectValueListIds = hasMore ? subjectValueListIds.slice(0, input.limit) : subjectValueListIds;
    const triples = await this.tripleRepository.findBySubjects(pageSubjectValueListIds);
    const expandedTriples = input.includeMetadata
      ? await this.expandTriplesWithMetadata(triples)
      : await this.expandTriplesWithoutMetadata(triples);
    const triplesBySubject = new Map<string, ExpandedTriple[]>();
    for (const triple of expandedTriples) {
      const subjectTriples = triplesBySubject.get(triple.subjectValueListId) ?? [];
      subjectTriples.push(triple);
      triplesBySubject.set(triple.subjectValueListId, subjectTriples);
    }
    const graphs = pageSubjectValueListIds.map((subjectValueListId) => ({
      subjectValueListId,
      triples: triplesBySubject.get(subjectValueListId) ?? [],
    }));
    const items = graphs.filter((graph): graph is SubjectValidationGraph => graph.triples[0] !== undefined).map((graph) => ({
      ...graph,
      subject: graph.triples[0]!.subject,
    }));

    return {
      items,
      ...(hasMore && pageSubjectValueListIds.length > 0 ? { nextCursor: pageSubjectValueListIds[pageSubjectValueListIds.length - 1] } : {})
    };
  }

  // The expansions read through the pool, outside any transaction, so the queries that they run at
  // the same time each get a connection of their own. A transaction's client runs one at a time.
  private async expandTriple(triple: TripleRecord, includeMetadata = true): Promise<ExpandedTriple> {
    const [subject, predicate, object] = await Promise.all([
      this.expandTripleValue(triple.id, 'subject', triple.subjectValueListId, includeMetadata),
      this.expandTripleValue(triple.id, 'predicate', triple.predicateValueListId, includeMetadata),
      this.expandTripleValue(triple.id, 'object', triple.objectValueListId, includeMetadata),
    ]);

    return {
      tripleId: triple.id,
      subjectValueListId: triple.subjectValueListId,
      predicateValueListId: triple.predicateValueListId,
      objectValueListId: triple.objectValueListId,
      subject,
      predicate,
      object,
    };
  }

  private async expandTriplesWithMetadata(triples: readonly TripleRecord[]): Promise<ExpandedTriple[]> {
    const expandedTriples: ExpandedTriple[] = [];

    for (let start = 0; start < triples.length; start += METADATA_EXPANSION_CHUNK) {
      const chunk = triples.slice(start, start + METADATA_EXPANSION_CHUNK);
      expandedTriples.push(...(await Promise.all(chunk.map((triple) => this.expandTriple(triple, true)))));
    }

    return expandedTriples;
  }

  private async expandTriplesWithoutMetadata(triples: readonly TripleRecord[]): Promise<ExpandedTriple[]> {
    const values = await this.valueReadService.readValues(triples.flatMap((triple) => [
      triple.subjectValueListId,
      triple.predicateValueListId,
      triple.objectValueListId,
    ]));
    const valuesById = new Map(values.map((value) => [value.valueListId, value]));

    return triples.map((triple) => ({
      tripleId: triple.id,
      subjectValueListId: triple.subjectValueListId,
      predicateValueListId: triple.predicateValueListId,
      objectValueListId: triple.objectValueListId,
      subject: valuesById.get(triple.subjectValueListId)!,
      predicate: valuesById.get(triple.predicateValueListId)!,
      object: valuesById.get(triple.objectValueListId)!,
    }));
  }

  /**
   * The `shapes:write` scope (ADR 0001): a request whose client lacks it may not insert or delete a
   * triple that touches the SHACL shapes: one with a SHACL term (`containsShapeTriples`), or one
   * whose subject is part of the stored shapes (`touchesStoredShapes`: a shape, a path node, a node
   * of a list of `sh:in`, `sh:and`, ...). The writes call it inside their transaction, right after
   * the validation lock and before anything is written: the stored shapes cannot change in between,
   * and a refusal rolls back an empty transaction. A dry run is refused too. Without a request client
   * the check fails closed, as for a client without the scope; HD's own work outside a request
   * declares itself with `runAsSystem`.
   */
  private async assertShapeScope(executor: QueryExecutor, inserted: readonly CoreTriple[], deleted: readonly CoreTriple[] = []): Promise<void> {
    if (currentRequestClient()?.scopes.has('shapes:write')) return;

    const changed = [...inserted, ...deleted];
    const touches = containsShapeTriples(changed)
      || (this.core !== undefined && await this.core.datasets.touchesStoredShapes(executor, changed.map((triple) => triple.subject.value), listNodeSubjects(changed)));
    if (touches) throw new ForbiddenException(scopeRequiredMessage('shapes:write'));
  }

  private async createTripleFromInputs(input: TripleCreateInput): Promise<ExpandedTriple> {
    assertNotReserved([input]);
    const tripleId = await this.createValidatedTriple(input);

    return this.readExpandedTripleById(tripleId);
  }

  private async createValidatedTriple(input: TripleCreateInput): Promise<string> {
    return this.databaseService.transaction((executor) =>
      this.createValidatedTripleInTransaction(input, executor),
    );
  }

  private async createAllOrNothingBatch(
    items: TripleBatchPreparedItem[],
    includeItems: boolean,
  ): Promise<TripleBatchCreateResult> {
    const firstFailure = items.find(isPreparedBatchFailure);

    if (firstFailure) {
      throw toHttpExceptionFromSummary(firstFailure.error);
    }

    const preparedInputs = items.map((item) => (item as TripleBatchPreparedSuccessItem).input);
    const tripleIds = await this.databaseService.transaction(async (executor) => {
      await executor.query(validationLock);
      await this.assertShapeScope(executor, preparedInputs.map((input, index) => inputTriple(input, `pending-${index}`)));
      const createdTripleIds: string[] = [];
      const affectedSubjectValueListIds = new Set<string>();
      const existingSubjects = new Map<string, boolean>();
      const newSubjectGraphs = new Map<string, SubjectValidationGraph>();
      const valueInputs = preparedInputs.flatMap((input) => [
        toValueStorageInput(input.subject.type, input.subject.value, 'subject'),
        toValueStorageInput(input.predicate.type, input.predicate.value, 'predicate'),
        toValueStorageInput(input.object.type, input.object.value, 'object'),
      ]);
      const bulkStore = (this.valueStorageService as Partial<ValueStorageService>).storeValuesInTransaction;
      const valueListIds = bulkStore
        ? await bulkStore.call(this.valueStorageService, executor, valueInputs)
        : await storeValuesWithLocalCache(this.valueStorageService, executor, valueInputs);
      let valueListIdIndex = 0;
      const resolvedInputs = preparedInputs.map((input) => ({
        input,
        values: {
          subjectValueListId: valueListIds[valueListIdIndex++]!,
          predicateValueListId: valueListIds[valueListIdIndex++]!,
          objectValueListId: valueListIds[valueListIdIndex++]!,
        },
      }));

      // The subject graphs serve only the legacy subject validation. The core validator checks the
      // whole dataset once, so it needs neither the per-subject lookups nor the graphs.
      const legacyValidation = !this.core;
      if (legacyValidation) {
        for (const { values: resolvedValues } of resolvedInputs) {
          const subjectAlreadyExists = existingSubjects.get(resolvedValues.subjectValueListId)
            ?? await this.tripleRepository.hasBySubject(resolvedValues.subjectValueListId, executor);
          existingSubjects.set(resolvedValues.subjectValueListId, subjectAlreadyExists);
        }
      }
      // PostgreSQL cannot upsert the same unique triple twice in one statement.
      // Keep the request-level result shape intact while issuing one write per unique triple.
      const uniqueValuesByKey = new Map<string, ResolvedTripleValueListIds>();
      for (const { values } of resolvedInputs) {
        uniqueValuesByKey.set(tripleValueListKey(values), values);
      }
      const createdTriples = await this.tripleRepository.insertTriples(
        [...uniqueValuesByKey.values()],
        executor,
      );
      const createdTriplesByKey = new Map(
        createdTriples.map((triple) => [tripleValueListKey(triple), triple]),
      );

      for (const { input: preparedInput, values: resolvedValues } of resolvedInputs) {
        const createdRecord = createdTriplesByKey.get(tripleValueListKey(resolvedValues));
        if (!createdRecord) {
          throw new InternalServerErrorException('Bulk triple insert did not return a stored triple.');
        }
        const createdTriple = {
          tripleId: createdRecord.id,
          ...resolvedValues,
        };
        if (legacyValidation && !existingSubjects.get(resolvedValues.subjectValueListId)) {
          appendNewSubjectGraphTriple(newSubjectGraphs, preparedInput, createdTriple);
        }
        createdTripleIds.push(createdTriple.tripleId);
        affectedSubjectValueListIds.add(createdTriple.subjectValueListId);
      }
      for (const [index, input] of preparedInputs.entries()) await this.persistObjectSemantics(input, createdTripleIds[index]!, executor);

      if (this.core) {
        const core = this.core;
        await core.assertWritten(executor, async () => ({ deleted: [], inserted: await core.datasets.readByIds(executor, [...new Set(createdTripleIds)]) }));
      } else {
        const graphs: SubjectValidationGraph[] = [];
        for (const subjectValueListId of affectedSubjectValueListIds) {
          const graph = newSubjectGraphs.get(subjectValueListId);
          if (graph) {
            graphs.push(graph);
          } else {
            graphs.push(await this.subjectShapeValidationService.getSubjectValidationGraph(
              subjectValueListId,
              executor,
            ));
          }
        }
        await this.subjectShapeValidationService.assertRelevantShapesForGraphs(graphs, executor);
      }

      return createdTripleIds;
    });
    const resultItems: TripleBatchResultSuccessItem[] = includeItems
      ? (await this.readExpandedTriplesByIdsInOrder(tripleIds)).map((triple, index) => ({
          index,
          success: true,
          triple,
        }))
      : [];

    return {
      mode: 'all-or-nothing',
      total: items.length,
      succeeded: items.length,
      failed: 0,
      items: resultItems,
    };
  }

  private async createBestEffortBatch(
    items: TripleBatchPreparedItem[],
    includeItems: boolean,
  ): Promise<TripleBatchCreateResult> {
    // The whole batch is refused before its first item is written. Each item checks again in its own
    // transaction, under the lock, in case the shapes change in between.
    await this.assertShapeScope(
      this.databaseService,
      items.filter((item): item is TripleBatchPreparedSuccessItem => !isPreparedBatchFailure(item)).map((item, index) => inputTriple(item.input, `pending-${index}`)),
    );
    const resultItems: Array<TripleBatchResultSuccessItem | TripleBatchResultFailureItem> = [];
    let succeeded = 0;

    for (const [index, item] of items.entries()) {
      if (isPreparedBatchFailure(item)) {
        resultItems.push({
          index,
          success: false,
          error: item.error,
        });
        continue;
      }

      try {
        const tripleId = await this.createValidatedTriple(item.input);
        succeeded += 1;

        if (includeItems) {
          resultItems.push({
            index,
            success: true,
            triple: await this.readExpandedTripleById(tripleId),
          });
        }
      } catch (error: unknown) {
        resultItems.push({
          index,
          success: false,
          error: toBatchItemError(error),
        });
      }
    }

    return {
      mode: 'best-effort',
      total: items.length,
      succeeded,
      failed: items.length - succeeded,
      items: resultItems,
    };
  }

  private async createValidatedTripleInTransaction(
    input: TripleCreateInput,
    executor: QueryExecutor,
  ): Promise<string> {
    await executor.query(validationLock);
    await this.assertShapeScope(executor, [inputTriple(input, 'pending-0')]);
    const createdTriple = await this.createTripleInTransaction(input, executor);

    if (this.core) {
      const core = this.core;
      await core.assertWritten(executor, async () => ({ deleted: [], inserted: await core.datasets.readByIds(executor, [createdTriple.tripleId]) }));
    } else {
      await this.subjectShapeValidationService.assertRelevantShapesForSubject(
        createdTriple.subjectValueListId,
        executor,
      );
    }

    return createdTriple.tripleId;
  }

  private async createTripleInTransaction(
    input: TripleCreateInput,
    executor: QueryExecutor,
    valueListIdsByValue?: Map<string, string>,
  ): Promise<ResolvedTripleValueListIds & { tripleId: string }> {
    const resolvedValues = await this.resolveTripleValuesInTransaction(
      input,
      executor,
      valueListIdsByValue,
    );
    const tripleId = await this.tripleRepository.insertTriple(
      resolvedValues.subjectValueListId,
      resolvedValues.predicateValueListId,
      resolvedValues.objectValueListId,
      executor,
    );
    await this.persistObjectSemantics(input, tripleId, executor);

    return {
      tripleId,
      ...resolvedValues,
    };
  }

  /** Only store metadata when OneDB's primitive representation would lose RDF semantics. */
  private async persistObjectSemantics(input: TripleCreateInput, tripleId: string, executor: QueryExecutor): Promise<void> {
    const stored = resolveOneDbWriteMapping(toValueStorageInput(input.object.type, input.object.value, 'object'));
    const fallback = inferRdfSemanticsFromStoredValue({ valueListId: '', dataTypeId: stored.mapping.dataTypeId, dataType: stored.mapping.dataType, rawValue: typeof input.object.value === 'boolean' ? input.object.value : String(input.object.value) });
    if (fallback.rdfTermType === input.object.rdfTermType && fallback.rdfDatatype === input.object.rdfDatatype) return;
    const pairs = [[RDF_TERM_KIND_PREDICATE_URI, getRdfTermKindUri(input.object.rdfTermType)]];
    if (input.object.rdfDatatype) pairs.push([RDF_DATATYPE_PREDICATE_URI, rdfDatatypeToIri(input.object.rdfDatatype)]);
    const subject = await this.valueStorageService.storeValueInTransaction(executor, {type:'uri',value:getTripleComponentMetadataSubjectUri(tripleId,'object')});
    for (const [predicate,object] of pairs) {
      const p = await this.valueStorageService.storeValueInTransaction(executor,{type:'uri',value:predicate!});
      const o = await this.valueStorageService.storeValueInTransaction(executor,{type:'uri',value:object!});
      await this.tripleRepository.insertTriple(subject,p,o,executor);
    }
  }

  private async resolveTripleValuesInTransaction(
    input: TripleCreateInput,
    executor: QueryExecutor,
    valueListIdsByValue?: Map<string, string>,
  ): Promise<ResolvedTripleValueListIds> {
    const storeValue = async (
      value: Parameters<ValueStorageService['storeValueInTransaction']>[1],
    ): Promise<string> => {
      const cacheKey = `${value.type}\u0000${typeof value.value}\u0000${String(value.value)}`;
      const cached = valueListIdsByValue?.get(cacheKey);
      if (cached) {
        return cached;
      }

      const stored = await this.valueStorageService.storeValueInTransaction(executor, value);
      valueListIdsByValue?.set(cacheKey, stored);
      return stored;
    };
    const subjectValueListId = await storeValue(
      toValueStorageInput(input.subject.type, input.subject.value, 'subject'),
    );
    const predicateValueListId = await storeValue(
      toValueStorageInput(input.predicate.type, input.predicate.value, 'predicate'),
    );
    const objectValueListId = await storeValue(
      toValueStorageInput(input.object.type, input.object.value, 'object'),
    );

    return {
      subjectValueListId,
      predicateValueListId,
      objectValueListId,
    };
  }

  private async readExpandedTripleById(tripleId: string): Promise<ExpandedTriple> {
    const storedTriple = await this.tripleRepository.findTripleById(tripleId);

    if (!storedTriple) {
      throw new InternalServerErrorException(`Inserted Triple ${tripleId} could not be read back`);
    }

    return this.expandTriple(storedTriple);
  }

  private async readExpandedTriplesByIdsInOrder(tripleIds: readonly string[]): Promise<ExpandedTriple[]> {
    if (tripleIds.length === 0) {
      return [];
    }

    const uniqueTripleIds = [...new Set(tripleIds)];
    const storedTriples = await this.tripleRepository.findByIds(uniqueTripleIds);
    const expandedTriples = await Promise.all(storedTriples.map((triple) => this.expandTriple(triple)));
    const tripleById = new Map(expandedTriples.map((triple) => [triple.tripleId, triple]));

    return tripleIds.map((tripleId) => {
      const expandedTriple = tripleById.get(tripleId);

      if (!expandedTriple) {
        throw new InternalServerErrorException(`Inserted Triple ${tripleId} could not be read back`);
      }

      return expandedTriple;
    });
  }

  private async expandTripleValue(
    tripleId: string,
    component: 'subject' | 'predicate' | 'object',
    valueListId: string,
    includeMetadata: boolean,
  ): Promise<ExpandedTripleValue> {
    const storedValue = await this.valueReadService.readValue(valueListId);

    if (!includeMetadata) {
      return {
        ...storedValue,
      };
    }

    const semantics = await resolveTripleComponentSemantics({
      executor: this.databaseService,
      tripleId,
      component,
      storedValue,
      valueLookupService: this.valueLookupService,
      valueReadService: this.valueReadService,
    });

    return {
      ...storedValue,
      rdfTermType: semantics.rdfTermType,
      ...(semantics.rdfDatatype ? { rdfDatatype: semantics.rdfDatatype } : {}),
      rdfTerm: buildRdfTerm(storedValue.rawValue, semantics.rdfTermType, semantics.rdfDatatype),
    };
  }

  private async resolveValueListFilter(
    exactValueListId: string | undefined,
    semanticFilter: TripleCreateInput['subject'] | undefined,
    position: 'subject' | 'predicate' | 'object',
  ): Promise<string[] | undefined> {
    const exactIds = exactValueListId ? [exactValueListId] : undefined;

    if (!semanticFilter) {
      return exactIds;
    }

    const matchingIds = await this.valueLookupService.findMatchingValueListIds(
      toValueStorageInput(semanticFilter.type, semanticFilter.value, position),
    );

    return intersectIdSets(exactIds, matchingIds);
  }
}

function uniqueValueListIds(valueListIds: readonly string[]): string[] {
  return [...new Set(valueListIds)];
}

function tripleValueListKey(values: ResolvedTripleValueListIds): string {
  return `${values.subjectValueListId}\u0000${values.predicateValueListId}\u0000${values.objectValueListId}`;
}

async function storeValuesWithLocalCache(
  valueStorageService: ValueStorageService,
  executor: QueryExecutor,
  inputs: readonly ValueStorageInput[],
): Promise<string[]> {
  const valueListIdsByValue = new Map<string, string>();
  const storedIds: string[] = [];
  for (const input of inputs) {
    const key = `${input.type}\u0000${typeof input.value}\u0000${String(input.value)}`;
    const cached = valueListIdsByValue.get(key);
    if (cached) {
      storedIds.push(cached);
      continue;
    }
    const stored = await valueStorageService.storeValueInTransaction(executor, input);
    valueListIdsByValue.set(key, stored);
    storedIds.push(stored);
  }
  return storedIds;
}

interface ResolvedTripleValueListIds {
  subjectValueListId: string;
  predicateValueListId: string;
  objectValueListId: string;
}

function appendNewSubjectGraphTriple(
  graphs: Map<string, SubjectValidationGraph>,
  input: TripleCreateInput,
  created: {
    tripleId: string;
    subjectValueListId: string;
    predicateValueListId: string;
    objectValueListId: string;
  },
): void {
  const triple: ValidationGraphTriple = {
    tripleId: created.tripleId,
    subjectValueListId: created.subjectValueListId,
    predicateValueListId: created.predicateValueListId,
    objectValueListId: created.objectValueListId,
    subject: validationGraphValue(input.subject, created.subjectValueListId, 'subject'),
    predicate: validationGraphValue(input.predicate, created.predicateValueListId, 'predicate'),
    object: validationGraphValue(input.object, created.objectValueListId, 'object'),
  };
  const graph = graphs.get(created.subjectValueListId);
  if (graph) {
    graph.triples.push(triple);
    return;
  }
  graphs.set(created.subjectValueListId, {
    subjectValueListId: created.subjectValueListId,
    subject: triple.subject,
    triples: [triple],
  });
}

function validationGraphValue(
  input: TripleValueInput,
  valueListId: string,
  component: 'subject' | 'predicate' | 'object',
): ValidationGraphValue {
  const stored = resolveOneDbWriteMapping(toValueStorageInput(input.type, input.value, component));
  return {
    valueListId,
    dataTypeId: stored.mapping.dataTypeId,
    dataType: stored.mapping.dataType,
    rawValue: Buffer.isBuffer(stored.rawValue) ? stored.rawValue.toString('hex').toUpperCase() : stored.rawValue,
    rdfTermType: input.rdfTermType,
    ...(input.rdfDatatype ? { rdfDatatype: input.rdfDatatype } : {}),
  };
}

function createDefaultTripleValueInput(datatype: TripleRawDatatype, value: TripleRawValue): TripleValueInput {
  const semantics = defaultRdfSemanticsForDatatype(datatype);

  return {
    type: datatype,
    value,
    rdfTermType: semantics.rdfTermType,
    ...(semantics.rdfDatatype ? { rdfDatatype: semantics.rdfDatatype } : {}),
  };
}

function toValueStorageInput(
  datatype: TripleRawDatatype,
  value: TripleRawValue,
  position: 'subject' | 'predicate' | 'object',
): ValueStorageInput {
  switch (datatype) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        throw new BadRequestException(`${position} must be a boolean for datatype boolean`);
      }

      return { type: 'boolean', value };
    case 'short':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(`${position} must be a string, number or bigint for datatype short`);
      }

      return { type: 'short', value };
    case 'int':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(`${position} must be a string, number or bigint for datatype int`);
      }

      return { type: 'int', value };
    case 'long':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(`${position} must be a string, number or bigint for datatype long`);
      }

      return { type: 'long', value };
    case 'integer':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(`${position} must be a string, number or bigint for datatype integer`);
      }

      return { type: 'integer', value };
    case 'decimal':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(
          `${position} must be a string, number or bigint for datatype decimal`,
        );
      }

      return { type: 'decimal', value };
    case 'numeric':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(
          `${position} must be a string, number or bigint for datatype numeric`,
        );
      }

      return { type: 'numeric', value };
    case 'double':
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new BadRequestException(`${position} must be a string or number for datatype double`);
      }

      return { type: 'double', value };
    case 'float':
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new BadRequestException(`${position} must be a string or number for datatype float`);
      }

      return { type: 'float', value };
    case 'date':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype date`);
      }

      return { type: 'date', value };
    case 'time':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype time`);
      }

      return { type: 'time', value };
    case 'dateTime':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype dateTime`);
      }

      return { type: 'dateTime', value };
    case 'hexBinary':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype hexBinary`);
      }

      return { type: 'hexBinary', value };
    case 'string':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype string`);
      }

      return { type: 'string', value };
    case 'uri':
      if (typeof value !== 'string') {
        throw new BadRequestException(`${position} must be a string for datatype uri`);
      }

      return { type: 'uri', value };
  }
}

function intersectIdSets(left: string[] | undefined, right: string[]): string[] {
  if (!left) {
    return right;
  }

  const rightSet = new Set(right);

  return left.filter((value) => rightSet.has(value));
}

function isEmptyFilter(value: string[] | undefined): boolean {
  return value !== undefined && value.length === 0;
}

function isReservedInput(input: TripleCreateInput): boolean {
  return isReservedMetadataTriple(input.subject.value, input.predicate.value);
}

/** Refuses triples in HD's reserved annotation namespace, for every client (400). */
function assertNotReserved(inputs: readonly TripleCreateInput[]): void {
  if (inputs.some(isReservedInput)) {
    throw new BadRequestException(RESERVED_NAMESPACE_MESSAGE);
  }
}

function isPreparedBatchFailure(item: TripleBatchPreparedItem): item is TripleBatchPreparedFailureItem {
  return 'error' in item;
}

function toBatchItemError(error: unknown): TripleBatchItemError {
  return toHttpErrorSummary(error, 'Unexpected batch processing error');
}
