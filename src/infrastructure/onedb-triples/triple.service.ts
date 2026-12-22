import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';

import { boundedText, escapeLogText } from '../../common/log-text';
import { scopeRequiredMessage } from '../../config/auth.config';
import {
  currentRequestClient,
  markCommitted,
  markNotProcessed,
} from '../../common/request-context';
import { buildRdfTerm } from '../../domain/rdf/rdf-term-renderer';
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
import type { SubjectValidationGraph } from '../../validation/shacl/validation.types';
import { TripleRepository } from './triple.repository';
import {
  inputTriple,
  stateHash,
  storedTerm,
  type CoreTerm,
  type CoreTriple,
} from '../../validation/shacl/core-dataset';
import { uniqueTerms } from '../../validation/shacl/core-incremental';
import { CoreValidationService } from '../../validation/shacl/core-validation.service';
import { containsShapeTriples, listNodeSubjects } from '../../validation/shacl/core-read-patterns';
import { isReservedMetadataTriple, RESERVED_NAMESPACE_MESSAGE } from './triple-rdf-metadata';
import { inferRdfSemanticsFromStoredValue } from '../onedb-values/stored-value-semantics';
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
  TripleFilterInput,
  TripleRepositorySubjectGraphPattern,
  TripleSubjectGraphSearchInput,
  ExpandedTriple,
  ExpandedTripleCollection,
  ExpandedTripleValue,
  TripleRecord,
  TripleTransactionResult,
  SubjectTriplePage,
} from './triple.types';
import type { TripleCreateInput, TripleValueInput } from '../../domain/triples/triple-values';

@Injectable()
export class TripleService {
  private readonly logger = new Logger(TripleService.name);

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
    @Inject(CoreValidationService)
    private readonly core: CoreValidationService,
  ) {}

  async mutateTriples(request: {
    deleteTripleIds: string[];
    insert: TripleCreateInput[];
    expectedStateHash?: string;
    dryRun: boolean;
  }): Promise<TripleTransactionResult> {
    const core = this.core;
    assertWritable(request.insert);
    const result = await core.underValidationLock(async (executor) => {
      // Only the triples that the change touches are read here: the deleted ones and the graphs
      // of the touched subjects. The validation reads what its mode needs, so that a full
      // validation reads the whole dataset once (#143).
      const deleted = new Set(request.deleteTripleIds);
      const deletedTriples = await core.datasets.readByIds(executor, [...deleted]);
      if (deleted.size !== request.deleteTripleIds.length || deletedTriples.length !== deleted.size)
        throw new ConflictException('Deleted triples are missing or duplicated');
      // The terms as the commit stores and reads them back, so the dry run judges the same forms
      // and hashes the subjects as stored. The API's parse refused what storage cannot hold.
      const inserts = await this.planInserts(request.insert, executor);
      // HD's reserved namespace is not for the API to delete from either.
      if (
        deletedTriples.some((triple) =>
          isReservedMetadataTriple(triple.subject.value, triple.predicate.value),
        )
      )
        throw new BadRequestException(RESERVED_NAMESPACE_MESSAGE);
      await this.assertShapeScope(executor, inserts, deletedTriples);
      const subjects = uniqueTerms([
        ...deletedTriples.map((t) => t.subject),
        ...inserts.map((t) => t.subject),
      ]);
      // A dry run validates with the whole dataset when the touched graphs needed it, instead of
      // reading it a second time.
      const { graphs, whole } = await this.touchedGraphs(executor, subjects);
      const hash = stateHash(graphs, subjects);
      if (request.expectedStateHash && request.expectedStateHash !== hash)
        throw new ConflictException('Touched subject graphs have changed');
      if (!request.dryRun && !request.expectedStateHash)
        throw new BadRequestException('expectedStateHash is required; obtain it with dryRun first');
      // The hash that was checked: a dry run's to send back, or the one the commit sent.
      const counts = {
        expectedStateHash: hash,
        deletedCount: deleted.size,
        insertedCount: inserts.length,
      };
      if (request.dryRun) {
        return {
          dryRun: true as const,
          ...counts,
          validation: await core.validatePlanned(
            executor,
            { deleted: deletedTriples, inserted: inserts },
            whole,
          ),
        };
      }
      const since = await core.datasets.lastTripleId(executor);
      await this.tripleRepository.deleteTriples(request.deleteTripleIds, executor);
      const insertedIds = await this.insertTriplesInTransaction(request.insert, executor);
      // A commit validates once: the dataset as written, inside the transaction. A violation
      // throws, which rolls the whole transaction back.
      const validation = await core.assertWritten(executor, {
        deleted: deletedTriples,
        insertedIds: [...new Set(insertedIds)],
        since,
      });
      // The touched graphs as committed, read in the same transaction and hashed as a dry run
      // hashes them: a dry run of the next change to the same subjects returns this hash (#130).
      const committed = await this.touchedGraphs(executor, subjects);
      return {
        dryRun: false as const,
        ...counts,
        validation,
        insertedTripleIds: insertedIds,
        stateHash: stateHash(committed.graphs, subjects),
      };
    });
    // A dry run commits nothing; a commit is recorded for the request's audit line.
    if (!request.dryRun) markCommitted();
    return result;
  }

  /**
   * The graphs of a transaction's touched subjects, for its state hash. IRI subjects are read by
   * their IRIs. With a literal subject, which only an older HD or SQL outside the API stored (ADR
   * 0009), the whole dataset is read, as full validation reads it: the reader finds a literal by
   * its value, and SQL outside the API can store one in a form that the lookup does not find, or
   * in several forms that read back as the same term (#258). `whole` is then that read.
   */
  private async touchedGraphs(
    executor: QueryExecutor,
    subjects: readonly CoreTerm[],
  ): Promise<{ graphs: CoreTriple[]; whole?: CoreTriple[] }> {
    if (subjects.every((subject) => subject.type === 'iri'))
      return { graphs: await this.core.datasets.reader(executor).triplesOfSubjects(subjects) };
    const whole = await this.core.datasets.read(executor, this.core.config.SHACL_MAX_DATA_TRIPLES);
    return { graphs: whole, whole };
  }

  /**
   * Triples to insert, with the terms the commit will store and read back (#121): each value goes
   * through the storage mapping and is read back as stored. The API's parse refused already what
   * storage cannot hold.
   */
  async planInserts(
    inputs: readonly TripleCreateInput[],
    executor: QueryExecutor,
  ): Promise<CoreTriple[]> {
    const positions = ['subject', 'predicate', 'object'] as const;
    const resolved = inputs.flatMap((input) =>
      positions.map((position) =>
        resolveOneDbWriteMapping(toStoredValueInput(input[position], position)),
      ),
    );
    const terms = (await this.valueReadService.plannedReadValues(resolved, executor)).map(
      storedTerm,
    );
    return inputs.map((_, index) => ({
      id: `pending-${index}`,
      subject: terms[3 * index]!,
      predicate: terms[3 * index + 1]!,
      object: terms[3 * index + 2]!,
    }));
  }

  async createTriple(input: TripleCreateInput): Promise<ExpandedTriple> {
    return this.createTripleFromInputs(input);
  }

  async createTripleBatch(input: TripleBatchCreateRequest): Promise<TripleBatchCreateResult> {
    // An item that may not be written (a literal subject or predicate, or a triple in the reserved
    // annotation namespace) is invalid input: it fails an all-or-nothing batch with 400, and fails
    // on its own in a best-effort batch.
    const items = input.items.map((item): TripleBatchPreparedItem => {
      const refusal = isPreparedBatchFailure(item) ? undefined : refusedInput(item.input);
      return refusal === undefined ? item : { error: { statusCode: 400, message: refusal } };
    });

    if (input.mode === 'all-or-nothing') {
      return this.createAllOrNothingBatch(items, input.includeItems ?? true);
    }

    return this.createBestEffortBatch(items, input.includeItems ?? true, input.requestClosed);
  }

  async getExpandedTriplesBySubject(
    subjectValueListIdInput: string | number | bigint,
    page: SubjectTriplePage,
  ): Promise<ExpandedTripleCollection> {
    const triples = await this.tripleRepository.findBySubject(subjectValueListIdInput, {
      limit: page.limit + 1,
      ...(page.cursor ? { cursor: page.cursor } : {}),
    });

    return this.expandPage(triples, page);
  }

  async getExpandedTriplesBySubjectAndPredicate(
    subjectValueListIdInput: string | number | bigint,
    predicateValueListIdInput: string | number | bigint,
    page: SubjectTriplePage,
  ): Promise<ExpandedTripleCollection> {
    const triples = await this.tripleRepository.findBySubjectAndPredicate(
      subjectValueListIdInput,
      predicateValueListIdInput,
      { limit: page.limit + 1, ...(page.cursor ? { cursor: page.cursor } : {}) },
    );

    return this.expandPage(triples, page);
  }

  /** The page of `limit` triples out of `limit + 1` read, with the cursor of the next one. */
  private async expandPage(
    triples: TripleRecord[],
    page: SubjectTriplePage,
  ): Promise<ExpandedTripleCollection> {
    const pageTriples = triples.slice(0, page.limit);
    const items = await this.expandTriples(pageTriples, page.includeMetadata);

    return triples.length > page.limit
      ? { items, nextCursor: pageTriples[pageTriples.length - 1]!.id }
      : { items };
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
    const found = await this.valueLookupService.findMatchingValueListIdsOfEach(
      keys.map((key) => terms.get(key)!),
    );
    const idsByKey = new Map(keys.map((key, index) => [key, found[index] ?? []]));

    // Equal patterns ask the same; one of them is enough.
    const patterns = new Map<string, TripleRepositorySubjectGraphPattern>();
    for (const pattern of searched) {
      const predicateValueListIds = idsByKey.get(pattern.predicate) ?? [];
      const objectValueListIds = uniqueValueListIds(
        pattern.objects.flatMap((key) => idsByKey.get(key) ?? []),
      );
      if (predicateValueListIds.length === 0 || objectValueListIds.length === 0) {
        return { items: [] };
      }
      const identity = JSON.stringify([
        [...predicateValueListIds].sort(),
        [...objectValueListIds].sort(),
      ]);
      patterns.set(identity, { predicateValueListIds, objectValueListIds });
    }

    const subjectValueListIds = await this.tripleRepository.findSubjectIdsMatchingPatterns(
      [...patterns.values()],
      input.limit + 1,
      input.cursor,
    );
    const hasMore = subjectValueListIds.length > input.limit;
    const pageSubjectValueListIds = hasMore
      ? subjectValueListIds.slice(0, input.limit)
      : subjectValueListIds;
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
    const items = graphs
      .filter((graph): graph is SubjectValidationGraph => graph.triples[0] !== undefined)
      .map((graph) => ({
        ...graph,
        subject: graph.triples[0]!.subject,
      }));

    return {
      items,
      ...(hasMore && pageSubjectValueListIds.length > 0
        ? { nextCursor: pageSubjectValueListIds[pageSubjectValueListIds.length - 1] }
        : {}),
    };
  }

  private async expandTriple(
    triple: TripleRecord,
    includeMetadata = true,
  ): Promise<ExpandedTriple> {
    const [expanded] = await this.expandTriples([triple], includeMetadata);

    return expanded!;
  }

  /**
   * Reads the values of the triples in one go and, with metadata, adds the RDF term of each: the
   * table that holds a value decides its term kind and datatype, so no further lookup is needed.
   */
  private async expandTriples(
    triples: readonly TripleRecord[],
    includeMetadata: boolean,
  ): Promise<ExpandedTriple[]> {
    if (triples.length === 0) {
      return [];
    }

    const values = await this.valueReadService.readValues(
      triples.flatMap((triple) => [
        triple.subjectValueListId,
        triple.predicateValueListId,
        triple.objectValueListId,
      ]),
    );
    const valuesById = new Map(
      values.map((value) => [
        value.valueListId,
        includeMetadata ? expandStoredValue(value) : value,
      ]),
    );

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
   * and a refusal rolls back an empty transaction. A dry run is refused too. Without a request
   * client the check fails closed, as for a client without the scope; HD's own work outside a
   * request declares itself with `runAsSystem`.
   */
  private async assertShapeScope(
    executor: QueryExecutor,
    inserted: readonly CoreTriple[],
    deleted: readonly CoreTriple[] = [],
  ): Promise<void> {
    if (currentRequestClient()?.scopes.has('shapes:write')) return;

    const changed = [...inserted, ...deleted];
    const touches =
      containsShapeTriples(changed) ||
      (await this.core.datasets.touchesStoredShapes(
        executor,
        changed.map((triple) => triple.subject.value),
        listNodeSubjects(changed),
      ));
    if (touches) throw new ForbiddenException(scopeRequiredMessage('shapes:write'));
  }

  private async createTripleFromInputs(input: TripleCreateInput): Promise<ExpandedTriple> {
    assertWritable([input]);
    const tripleId = await this.createValidatedTriple(input);

    return this.readExpandedTripleById(tripleId);
  }

  private async createValidatedTriple(input: TripleCreateInput): Promise<string> {
    const tripleId = await this.core.underValidationLock((executor) =>
      this.createValidatedTripleInTransaction(input, executor),
    );
    markCommitted();
    return tripleId;
  }

  private async createAllOrNothingBatch(
    items: TripleBatchPreparedItem[],
    includeItems: boolean,
  ): Promise<TripleBatchCreateResult> {
    // The first item that failed refuses the batch with its message and its position (#130).
    const index = items.findIndex(isPreparedBatchFailure);
    const firstFailure = items[index];

    if (firstFailure && isPreparedBatchFailure(firstFailure)) {
      throw toHttpExceptionFromSummary({ ...firstFailure.error, index });
    }

    const preparedInputs = items.map((item) => (item as TripleBatchPreparedSuccessItem).input);
    const tripleIds = await this.core.underValidationLock(async (executor) => {
      await this.assertShapeScope(
        executor,
        preparedInputs.map((input, index) => inputTriple(input, `pending-${index}`)),
      );
      const since = await this.core.datasets.lastTripleId(executor);
      const createdTripleIds = await this.insertTriplesInTransaction(preparedInputs, executor);
      await this.core.assertWritten(executor, {
        deleted: [],
        insertedIds: [...new Set(createdTripleIds)],
        since,
      });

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
    requestClosed: (() => boolean) | undefined,
  ): Promise<TripleBatchCreateResult> {
    // The whole batch is refused before its first item is written. Each item checks again in its
    // own transaction, under the lock, in case the shapes change in between.
    await this.assertShapeScope(
      this.databaseService,
      items
        .filter((item): item is TripleBatchPreparedSuccessItem => !isPreparedBatchFailure(item))
        .map((item, index) => inputTriple(item.input, `pending-${index}`)),
    );
    const resultItems: Array<TripleBatchResultSuccessItem | TripleBatchResultFailureItem> = [];
    let processed = 0;
    let succeeded = 0;

    for (const [index, item] of items.entries()) {
      // A client that is gone waits for no answer: the items after the one that ran are neither
      // validated nor written, so that they no longer hold every other write back (#252).
      if (requestClosed?.()) {
        markNotProcessed(items.length - index);
        break;
      }
      processed += 1;

      if (isPreparedBatchFailure(item)) {
        resultItems.push({
          index,
          success: false,
          error: item.error,
        });
        continue;
      }

      let tripleId: string;
      try {
        tripleId = await this.createValidatedTriple(item.input);
      } catch (error: unknown) {
        resultItems.push({
          index,
          success: false,
          error: toBatchItemError(error),
        });
        continue;
      }
      succeeded += 1;

      if (includeItems) {
        resultItems.push({
          index,
          success: true,
          ...(await this.readCommittedItem(index, tripleId)),
        });
      }
    }

    return {
      mode: 'best-effort',
      total: items.length,
      succeeded,
      failed: processed - succeeded,
      items: resultItems,
    };
  }

  /**
   * The triple of a best-effort item that committed, read back after its commit. The item stays a
   * success when that read fails, without its triple (#272), and a warning names the item and why;
   * an unexpected error of HD is logged with its stack as well.
   */
  private async readCommittedItem(
    index: number,
    tripleId: string,
  ): Promise<{ triple?: ExpandedTriple }> {
    try {
      return { triple: await this.readExpandedTripleById(tripleId) };
    } catch (error: unknown) {
      const { statusCode, message } = toHttpErrorSummary(
        error,
        'Unexpected error reading a committed batch item back',
      );
      this.logger.warn(
        `Batch item ${index} committed as triple ${tripleId}, but reading it back failed: ${statusCode} ${escapeLogText(boundedText(message))}`,
      );
      return {};
    }
  }

  /**
   * Stores the values of the inputs and writes their triples with a fixed number of statements:
   * those of `storeValuesInTransaction` and two for the triples, however many there are. Each input
   * gets the id of its triple, also when the triple was stored already or occurs twice. The caller
   * holds the validation lock and validates.
   */
  private async insertTriplesInTransaction(
    inputs: readonly TripleCreateInput[],
    executor: QueryExecutor,
  ): Promise<string[]> {
    const valueListIds = await this.valueStorageService.storeValuesInTransaction(
      executor,
      inputs.flatMap((input) => [
        toStoredValueInput(input.subject, 'subject'),
        toStoredValueInput(input.predicate, 'predicate'),
        toStoredValueInput(input.object, 'object'),
      ]),
    );
    const resolvedInputs = inputs.map(
      (_, index): ResolvedTripleValueListIds => ({
        subjectValueListId: valueListIds[3 * index]!,
        predicateValueListId: valueListIds[3 * index + 1]!,
        objectValueListId: valueListIds[3 * index + 2]!,
      }),
    );

    // Each unique triple is written once; every input maps back to its stored triple by its
    // values, so the request-level result keeps its shape.
    const uniqueValuesByKey = new Map<string, ResolvedTripleValueListIds>();
    for (const values of resolvedInputs) {
      uniqueValuesByKey.set(tripleValueListKey(values), values);
    }
    const createdTriples = await this.tripleRepository.insertTriples(
      [...uniqueValuesByKey.values()],
      executor,
    );
    const createdTriplesByKey = new Map(
      createdTriples.map((triple) => [tripleValueListKey(triple), triple]),
    );

    return resolvedInputs.map((values) => {
      const createdRecord = createdTriplesByKey.get(tripleValueListKey(values));
      if (!createdRecord) {
        throw new InternalServerErrorException(
          'Bulk triple insert did not return a stored triple.',
        );
      }
      return createdRecord.id;
    });
  }

  private async createValidatedTripleInTransaction(
    input: TripleCreateInput,
    executor: QueryExecutor,
  ): Promise<string> {
    // The caller holds the validation lock (createValidatedTriple).
    await this.assertShapeScope(executor, [inputTriple(input, 'pending-0')]);
    const since = await this.core.datasets.lastTripleId(executor);
    const createdTriple = await this.createTripleInTransaction(input, executor);
    await this.core.assertWritten(executor, {
      deleted: [],
      insertedIds: [createdTriple.tripleId],
      since,
    });

    return createdTriple.tripleId;
  }

  private async createTripleInTransaction(
    input: TripleCreateInput,
    executor: QueryExecutor,
  ): Promise<ResolvedTripleValueListIds & { tripleId: string }> {
    const resolvedValues = await this.resolveTripleValuesInTransaction(input, executor);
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
  ): Promise<ResolvedTripleValueListIds> {
    const storeValue = (value: Parameters<ValueStorageService['storeValueInTransaction']>[1]) =>
      this.valueStorageService.storeValueInTransaction(executor, value);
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

  private async readExpandedTriplesByIdsInOrder(
    tripleIds: readonly string[],
  ): Promise<ExpandedTriple[]> {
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
        throw new InternalServerErrorException(
          `Inserted Triple ${tripleId} could not be read back`,
        );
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
    rdfTerm: buildRdfTerm(
      storedValue.rawValue,
      semantics.rdfTermType,
      semantics.rdfDatatype,
      semantics.language,
    ),
  };
}

/** The identity of a value to store, for the caches of a transaction. */
function storageInputKey(input: ValueStorageInput): string {
  const qualifier =
    'datatype' in input ? input.datatype : 'language' in input ? input.language : '';
  return `${input.type}\u0000${typeof input.value}\u0000${String(input.value)}\u0000${qualifier}`;
}

function tripleValueListKey(values: ResolvedTripleValueListIds): string {
  return `${values.subjectValueListId}\u0000${values.predicateValueListId}\u0000${values.objectValueListId}`;
}

interface ResolvedTripleValueListIds {
  subjectValueListId: string;
  predicateValueListId: string;
  objectValueListId: string;
}

/**
 * The value stored for a component: a typed literal goes to its table with its datatype IRI, a
 * language-tagged literal to its table with its language.
 */
function toStoredValueInput(
  input: TripleValueInput,
  position: 'subject' | 'predicate' | 'object',
): ValueStorageInput {
  if (input.type === 'typedLiteral') {
    if (!input.rdfDatatype) {
      throw new BadRequestException(`${position} must name the datatype of a typed literal`);
    }

    return {
      type: 'typedLiteral',
      value: String(input.value),
      datatype: rdfDatatypeToIri(input.rdfDatatype),
    };
  }

  if (input.type === 'langString') {
    if (input.language === undefined) {
      throw new BadRequestException(
        `${position} must name the language of a language-tagged literal`,
      );
    }

    return { type: 'langString', value: String(input.value), language: input.language };
  }

  // The API parsed the value with its datatype's row of the registry (`parseLiteralValue`), which
  // gives each datatype its value in the type and form that the storage mapping writes as it is.
  return { type: input.type, value: input.value } as ValueStorageInput;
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

/**
 * Why a triple may not be written, or `undefined`: a subject or predicate that is not an IRI,
 * judged by the table that would hold it (ADR 0009), or a subject or predicate in HD's reserved
 * annotation namespace. Triples stored before the rule stay readable, and can be deleted.
 */
function refusedInput(input: TripleCreateInput): string | undefined {
  for (const position of ['subject', 'predicate'] as const) {
    if (input[position].type !== 'uri') {
      return `${position} must be an IRI; only the object of a triple can be a literal`;
    }
  }
  return isReservedMetadataTriple(input.subject.value, input.predicate.value)
    ? RESERVED_NAMESPACE_MESSAGE
    : undefined;
}

/** Refuses, for every client, a write with a triple that {@link refusedInput} refuses (400). */
function assertWritable(inputs: readonly TripleCreateInput[]): void {
  for (const input of inputs) {
    const refusal = refusedInput(input);
    if (refusal !== undefined) throw new BadRequestException(refusal);
  }
}

function isPreparedBatchFailure(
  item: TripleBatchPreparedItem,
): item is TripleBatchPreparedFailureItem {
  return 'error' in item;
}

function toBatchItemError(error: unknown): TripleBatchItemError {
  return toHttpErrorSummary(error, 'Unexpected batch processing error');
}
