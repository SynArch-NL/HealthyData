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
import { currentRequestClient, markCommitted } from '../../auth/request-context';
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
import { validationLock, inputTriple, stateHash, storedTerm, type CoreTriple } from '../../validation/shacl/core-dataset';
import { UnreadableNode, uniqueTerms } from '../../validation/shacl/core-incremental';
import { CoreValidationService } from '../../validation/shacl/core-validation.service';
import { containsShapeTriples, listNodeSubjects } from '../../validation/shacl/core-read-patterns';
import { ValidationFailedException } from '../../validation/shacl/validation.exception';
import { isReservedMetadataTriple, RESERVED_NAMESPACE_MESSAGE } from './triple-rdf-metadata';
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
    const result = await this.databaseService.exclusiveTransaction(validationLock, async executor => {
      // With incremental validation, only the triples that the change touches are read: the deleted
      // ones and the graphs of the touched subjects. Otherwise the whole dataset, once.
      const before = core.config.SHACL_INCREMENTAL_VALIDATION ? undefined : await core.datasets.read(executor,core.config.SHACL_MAX_DATA_TRIPLES);
      const deleted = new Set(request.deleteTripleIds);
      const deletedTriples = before ? before.filter(t => deleted.has(t.id)) : await core.datasets.readByIds(executor,[...deleted]);
      if (deleted.size !== request.deleteTripleIds.length || deletedTriples.length !== deleted.size) throw new ConflictException('Deleted triples are missing or duplicated');
      // The terms as the commit stores and reads them back, so the dry run judges the same forms,
      // refuses what storage refuses, and hashes the subjects as stored.
      const inserts = await this.planInserts(request.insert, executor);
      // HD's reserved namespace is not for the API to delete from either.
      if (deletedTriples.some(triple => isReservedMetadataTriple(triple.subject.value, triple.predicate.value))) throw new BadRequestException(RESERVED_NAMESPACE_MESSAGE);
      await this.assertShapeScope(executor, inserts, deletedTriples);
      const subjects = uniqueTerms([...deletedTriples.map(t => t.subject), ...inserts.map(t => t.subject)]);
      // The graphs of the touched subjects, read by term. A literal subject that cannot be looked up
      // by its value (UnreadableNode) is found in the whole dataset, as full validation reads it.
      const graphs = before ?? await core.datasets.reader(executor).triplesOfSubjects(subjects).catch(async (error: unknown) => {
        if (!(error instanceof UnreadableNode)) throw error;
        return core.datasets.read(executor,core.config.SHACL_MAX_DATA_TRIPLES);
      });
      const hash = stateHash(graphs,subjects);
      if (request.expectedStateHash && request.expectedStateHash !== hash) throw new ConflictException('Touched subject graphs have changed');
      if (!request.dryRun && !request.expectedStateHash) throw new BadRequestException('expectedStateHash is required; obtain it with dryRun first');
      const counts = {dryRun:request.dryRun,expectedStateHash:hash,deletedCount:deleted.size,insertedCount:inserts.length};
      if (request.dryRun) {
        return {...counts,validation:await core.validatePlanned(executor,{deleted:deletedTriples,inserted:inserts},before)};
      }
      const since = await core.datasets.lastTripleId(executor);
      if (deleted.size) await executor.query('DELETE FROM "Triples" WHERE "id" = ANY($1::bigint[])',[request.deleteTripleIds]);
      const valueCache = new Map<string,string>();
      const insertedIds: string[] = [];
      for (const input of request.insert) insertedIds.push((await this.createTripleInTransaction(input,executor,valueCache)).tripleId);
      // A commit validates once: the dataset as written, inside the transaction. A violation throws,
      // which rolls the whole transaction back.
      const validation = await core.assertWritten(executor,{deleted:deletedTriples,insertedIds,since});
      return {...counts,validation};
    });
    // A dry run commits nothing; a commit is recorded for the request's audit line.
    if (!request.dryRun) markCommitted();
    return result;
  }

  /**
   * Triples to insert, with the terms the commit will store and read back (#121): each value goes
   * through the storage mapping, which refuses what storage refuses, and is read back as stored.
   */
  async planInserts(inputs: readonly TripleCreateInput[], executor: QueryExecutor): Promise<CoreTriple[]> {
    const positions = ['subject', 'predicate', 'object'] as const;
    const resolved = inputs.flatMap((input) => positions.map((position) => resolveOneDbWriteMapping(toStoredValueInput(input[position], position))));
    const terms = (await this.valueReadService.plannedReadValues(resolved, executor)).map(storedTerm);
    return inputs.map((_, index) => ({ id: `pending-${index}`, subject: terms[3 * index]!, predicate: terms[3 * index + 1]!, object: terms[3 * index + 2]! }));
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

    return this.expandTriples(triples, includeMetadata);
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

    return this.expandTriples(triples, includeMetadata);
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
    const items = await this.expandTriples(pageTriples, filters.includeMetadata);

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
    // Every predicate and object of the search once, resolved with one statement per value table.
    const terms = new Map<string, ValueStorageInput>();
    const termKey = (value: TripleValueInput, position: 'predicate' | 'object'): string => {
      const stored = toStoredValueInput(value, position);
      const key = storageInputKey(stored);
      terms.set(key, stored);
      return key;
    };
    const searched = input.patterns.map((pattern) => ({
      predicate: termKey(pattern.predicate, 'predicate'),
      objects: [...new Set(pattern.objects.map((object) => termKey(object, 'object')))],
    }));
    const keys = [...terms.keys()];
    const found = await this.valueLookupService.findMatchingValueListIdsOfEach(keys.map((key) => terms.get(key)!));
    const idsByKey = new Map(keys.map((key, index) => [key, found[index] ?? []]));

    // Equal patterns ask the same; one of them is enough.
    const patterns = new Map<string, TripleRepositorySubjectGraphPattern>();
    for (const pattern of searched) {
      const predicateValueListIds = idsByKey.get(pattern.predicate) ?? [];
      const objectValueListIds = uniqueValueListIds(pattern.objects.flatMap((key) => idsByKey.get(key) ?? []));
      if (predicateValueListIds.length === 0 || objectValueListIds.length === 0) {
        return { items: [] };
      }
      const identity = JSON.stringify([[...predicateValueListIds].sort(), [...objectValueListIds].sort()]);
      patterns.set(identity, { predicateValueListIds, objectValueListIds });
    }

    const subjectValueListIds = await this.tripleRepository.findSubjectIdsMatchingPatterns(
      [...patterns.values()],
      input.limit + 1,
      input.cursor,
    );
    const hasMore = subjectValueListIds.length > input.limit;
    const pageSubjectValueListIds = hasMore ? subjectValueListIds.slice(0, input.limit) : subjectValueListIds;
    const triples = await this.tripleRepository.findBySubjects(pageSubjectValueListIds);
    const expandedTriples = await this.expandTriples(triples, input.includeMetadata);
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

  private async expandTriple(triple: TripleRecord, includeMetadata = true): Promise<ExpandedTriple> {
    const [expanded] = await this.expandTriples([triple], includeMetadata);

    return expanded!;
  }

  /**
   * Reads the values of the triples in one go and, with metadata, adds the RDF term of each: the
   * table that holds a value decides its term kind and datatype, so no further lookup is needed.
   */
  private async expandTriples(triples: readonly TripleRecord[], includeMetadata: boolean): Promise<ExpandedTriple[]> {
    if (triples.length === 0) {
      return [];
    }

    const values = await this.valueReadService.readValues(triples.flatMap((triple) => [
      triple.subjectValueListId,
      triple.predicateValueListId,
      triple.objectValueListId,
    ]));
    const valuesById = new Map(values.map((value) => [value.valueListId, includeMetadata ? expandStoredValue(value) : value]));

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
    const tripleId = await this.databaseService.exclusiveTransaction(validationLock, (executor) =>
      this.createValidatedTripleInTransaction(input, executor),
    );
    markCommitted();
    return tripleId;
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
    const tripleIds = await this.databaseService.exclusiveTransaction(validationLock, async (executor) => {
      await this.assertShapeScope(executor, preparedInputs.map((input, index) => inputTriple(input, `pending-${index}`)));
      const createdTripleIds: string[] = [];
      const affectedSubjectValueListIds = new Set<string>();
      const existingSubjects = new Map<string, boolean>();
      const newSubjectGraphs = new Map<string, SubjectValidationGraph>();
      const valueInputs = preparedInputs.flatMap((input) => [
        toStoredValueInput(input.subject, 'subject'),
        toStoredValueInput(input.predicate, 'predicate'),
        toStoredValueInput(input.object, 'object'),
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
      const since = this.core ? await this.core.datasets.lastTripleId(executor) : '0';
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

      if (this.core) {
        const core = this.core;
        await core.assertWritten(executor, { deleted: [], insertedIds: [...new Set(createdTripleIds)], since });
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
    markCommitted();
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
    // The caller holds the validation lock (createValidatedTriple).
    await this.assertShapeScope(executor, [inputTriple(input, 'pending-0')]);
    const since = this.core ? await this.core.datasets.lastTripleId(executor) : '0';
    const createdTriple = await this.createTripleInTransaction(input, executor);

    if (this.core) {
      await this.core.assertWritten(executor, { deleted: [], insertedIds: [createdTriple.tripleId], since });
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

    return {
      tripleId,
      ...resolvedValues,
    };
  }

  private async resolveTripleValuesInTransaction(
    input: TripleCreateInput,
    executor: QueryExecutor,
    valueListIdsByValue?: Map<string, string>,
  ): Promise<ResolvedTripleValueListIds> {
    const storeValue = async (
      value: Parameters<ValueStorageService['storeValueInTransaction']>[1],
    ): Promise<string> => {
      const cacheKey = storageInputKey(value);
      const cached = valueListIdsByValue?.get(cacheKey);
      if (cached) {
        return cached;
      }

      const stored = await this.valueStorageService.storeValueInTransaction(executor, value);
      valueListIdsByValue?.set(cacheKey, stored);
      return stored;
    };
    const subjectValueListId = await storeValue(toStoredValueInput(input.subject, 'subject'));
    const predicateValueListId = await storeValue(toStoredValueInput(input.predicate, 'predicate'));
    const objectValueListId = await storeValue(toStoredValueInput(input.object, 'object'));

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
    const expandedTriples = await this.expandTriples(storedTriples, true);
    const tripleById = new Map(expandedTriples.map((triple) => [triple.tripleId, triple]));

    return tripleIds.map((tripleId) => {
      const expandedTriple = tripleById.get(tripleId);

      if (!expandedTriple) {
        throw new InternalServerErrorException(`Inserted Triple ${tripleId} could not be read back`);
      }

      return expandedTriple;
    });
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
      toStoredValueInput(semanticFilter, position),
    );

    return intersectIdSets(exactIds, matchingIds);
  }
}

function uniqueValueListIds(valueListIds: readonly string[]): string[] {
  return [...new Set(valueListIds)];
}

/** A stored value with the RDF term it is, as the reads return it with metadata. */
function expandStoredValue(storedValue: ExpandedTripleValue): ExpandedTripleValue {
  const semantics = inferRdfSemanticsFromStoredValue(storedValue);

  return {
    ...storedValue,
    rdfTermType: semantics.rdfTermType,
    ...(semantics.rdfDatatype ? { rdfDatatype: semantics.rdfDatatype } : {}),
    rdfTerm: buildRdfTerm(storedValue.rawValue, semantics.rdfTermType, semantics.rdfDatatype, semantics.language),
  };
}

/** The identity of a value to store, for the caches of a transaction. */
function storageInputKey(input: ValueStorageInput): string {
  const qualifier = 'datatype' in input ? input.datatype : 'language' in input ? input.language : '';
  return `${input.type}\u0000${typeof input.value}\u0000${String(input.value)}\u0000${qualifier}`;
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
    const key = storageInputKey(input);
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
  const stored = resolveOneDbWriteMapping(toStoredValueInput(input, component));
  return {
    valueListId,
    dataTypeId: stored.mapping.dataTypeId,
    dataType: stored.mapping.dataType,
    rawValue: Buffer.isBuffer(stored.rawValue) ? stored.rawValue.toString('hex').toUpperCase() : stored.rawValue,
    ...(stored.qualifier !== undefined && stored.mapping.qualifier ? { [stored.mapping.qualifier.field]: stored.qualifier } : {}),
    rdfTermType: input.rdfTermType,
    ...(input.rdfDatatype ? { rdfDatatype: input.rdfDatatype } : {}),
    ...(input.language !== undefined ? { language: input.language } : {}),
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

/**
 * The value stored for a component: a typed literal goes to its table with its datatype IRI, a
 * language-tagged literal to its table with its language.
 */
function toStoredValueInput(input: TripleValueInput, position: 'subject' | 'predicate' | 'object'): ValueStorageInput {
  if (input.type === 'typedLiteral') {
    if (!input.rdfDatatype) {
      throw new BadRequestException(`${position} must name the datatype of a typed literal`);
    }

    return { type: 'typedLiteral', value: String(input.value), datatype: rdfDatatypeToIri(input.rdfDatatype) };
  }

  if (input.type === 'langString') {
    if (input.language === undefined) {
      throw new BadRequestException(`${position} must name the language of a language-tagged literal`);
    }

    return { type: 'langString', value: String(input.value), language: input.language };
  }

  return toValueStorageInput(input.type, input.value, position);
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
