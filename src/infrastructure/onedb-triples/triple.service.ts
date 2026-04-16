import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';

import { rdfDatatypeIriToPrefixed, rdfDatatypeToIri } from '../../domain/rdf/rdf-datatype-registry';
import { buildRdfTerm } from '../../domain/rdf/rdf-term-renderer';
import {
  defaultRdfSemanticsForDatatype,
  inferRdfSemanticsFromStoredValue,
  type RdfTermSemantics,
} from '../../domain/rdf/rdf-term-semantics';
import { DatabaseService, type QueryExecutor } from '../db/database.service';
import type { ValueStorageInput } from '../onedb-values/one-db-value.types';
import { ValueLookupService } from '../onedb-values/value-lookup.service';
import { ValueReadService } from '../onedb-values/value-read.service';
import { ValueStorageService } from '../onedb-values/value-storage.service';
import { TripleRepository } from './triple.repository';
import {
  getRdfTermKindUri,
  getTripleComponentMetadataSubjectUri,
  parseRdfTermKindUri,
  RDF_DATATYPE_PREDICATE_URI,
  RDF_TERM_KIND_PREDICATE_URI,
} from './triple-rdf-metadata';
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
  ) {}

  async createTriple(input: TripleCreateInput): Promise<ExpandedTriple> {
    return this.createTripleFromInputs(input);
  }

  async createTripleBatch(input: TripleBatchCreateRequest): Promise<TripleBatchCreateResult> {
    if (input.mode === 'all-or-nothing') {
      return this.createAllOrNothingBatch(input.items);
    }

    return this.createBestEffortBatch(input.items);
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
  ): Promise<ExpandedTriple[]> {
    const triples = await this.tripleRepository.findBySubject(subjectValueListIdInput);

    return Promise.all(triples.map((triple) => this.expandTriple(triple)));
  }

  async getExpandedTriplesBySubjectAndPredicate(
    subjectValueListIdInput: string | number | bigint,
    predicateValueListIdInput: string | number | bigint,
  ): Promise<ExpandedTriple[]> {
    const triples = await this.tripleRepository.findBySubjectAndPredicate(
      subjectValueListIdInput,
      predicateValueListIdInput,
    );

    return Promise.all(triples.map((triple) => this.expandTriple(triple)));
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
    const items = await Promise.all(
      pageTriples.map((triple) => this.expandTriple(triple, filters.includeMetadata)),
    );

    if (hasMore && pageTriples.length > 0) {
      return {
        items,
        nextCursor: pageTriples[pageTriples.length - 1]!.id,
      };
    }

    return { items };
  }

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

  private async createTripleFromInputs(input: TripleCreateInput): Promise<ExpandedTriple> {
    const tripleId = await this.databaseService.transaction((executor) =>
      this.createTripleInTransaction(input, executor),
    );

    return this.readExpandedTripleById(tripleId);
  }

  private async createAllOrNothingBatch(
    items: TripleBatchPreparedItem[],
  ): Promise<TripleBatchCreateResult> {
    const firstFailure = items.find(isPreparedBatchFailure);

    if (firstFailure) {
      throw toHttpException(firstFailure.error);
    }

    const preparedInputs = items.map((item) => (item as TripleBatchPreparedSuccessItem).input);
    const tripleIds = await this.databaseService.transaction(async (executor) => {
      const createdTripleIds: string[] = [];

      for (const preparedInput of preparedInputs) {
        createdTripleIds.push(await this.createTripleInTransaction(preparedInput, executor));
      }

      return createdTripleIds;
    });
    const expandedTriples = await this.readExpandedTriplesByIdsInOrder(tripleIds);
    const resultItems: TripleBatchResultSuccessItem[] = expandedTriples.map((triple, index) => ({
      index,
      success: true,
      triple,
    }));

    return {
      mode: 'all-or-nothing',
      total: items.length,
      succeeded: items.length,
      failed: 0,
      items: resultItems,
    };
  }

  private async createBestEffortBatch(items: TripleBatchPreparedItem[]): Promise<TripleBatchCreateResult> {
    const resultItems: Array<TripleBatchResultSuccessItem | TripleBatchResultFailureItem> = [];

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
        const triple = await this.createTripleFromInputs(item.input);

        resultItems.push({
          index,
          success: true,
          triple,
        });
      } catch (error: unknown) {
        resultItems.push({
          index,
          success: false,
          error: toBatchItemError(error),
        });
      }
    }

    const succeeded = resultItems.filter((item) => item.success).length;

    return {
      mode: 'best-effort',
      total: items.length,
      succeeded,
      failed: items.length - succeeded,
      items: resultItems,
    };
  }

  private async createTripleInTransaction(
    input: TripleCreateInput,
    executor: QueryExecutor,
  ): Promise<string> {
    const subjectValueListId = await this.valueStorageService.storeValueInTransaction(
      executor,
      toValueStorageInput(input.subject.type, input.subject.value, 'subject'),
    );
    const predicateValueListId = await this.valueStorageService.storeValueInTransaction(
      executor,
      toValueStorageInput(input.predicate.type, input.predicate.value, 'predicate'),
    );
    const objectValueListId = await this.valueStorageService.storeValueInTransaction(
      executor,
      toValueStorageInput(input.object.type, input.object.value, 'object'),
    );

    const createdTripleId = await this.tripleRepository.insertTriple(
      subjectValueListId,
      predicateValueListId,
      objectValueListId,
      executor,
    );

    await this.persistTripleComponentMetadata(createdTripleId, 'subject', input.subject, executor);
    await this.persistTripleComponentMetadata(createdTripleId, 'predicate', input.predicate, executor);
    await this.persistTripleComponentMetadata(createdTripleId, 'object', input.object, executor);

    return createdTripleId;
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

  private async persistTripleComponentMetadata(
    tripleId: string,
    component: 'subject' | 'predicate' | 'object',
    value: TripleValueInput,
    executor: QueryExecutor,
  ): Promise<void> {
    const metadataSubjectValueListId = await this.valueStorageService.storeValueInTransaction(executor, {
      type: 'uri',
      value: getTripleComponentMetadataSubjectUri(tripleId, component),
    });
    const rdfTermKindPredicateValueListId = await this.valueStorageService.storeValueInTransaction(executor, {
      type: 'uri',
      value: RDF_TERM_KIND_PREDICATE_URI,
    });
    const rdfTermKindObjectValueListId = await this.valueStorageService.storeValueInTransaction(executor, {
      type: 'uri',
      value: getRdfTermKindUri(value.rdfTermType),
    });

    await this.tripleRepository.insertTriple(
      metadataSubjectValueListId,
      rdfTermKindPredicateValueListId,
      rdfTermKindObjectValueListId,
      executor,
    );

    if (!value.rdfDatatype) {
      return;
    }

    const rdfDatatypePredicateValueListId = await this.valueStorageService.storeValueInTransaction(executor, {
      type: 'uri',
      value: RDF_DATATYPE_PREDICATE_URI,
    });
    const rdfDatatypeObjectValueListId = await this.valueStorageService.storeValueInTransaction(executor, {
      type: 'uri',
      value: rdfDatatypeToIri(value.rdfDatatype),
    });

    await this.tripleRepository.insertTriple(
      metadataSubjectValueListId,
      rdfDatatypePredicateValueListId,
      rdfDatatypeObjectValueListId,
      executor,
    );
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

    const semantics = await this.readTripleComponentMetadata(tripleId, component, storedValue);

    return {
      ...storedValue,
      rdfTermType: semantics.rdfTermType,
      ...(semantics.rdfDatatype ? { rdfDatatype: semantics.rdfDatatype } : {}),
      rdfTerm: buildRdfTerm(storedValue.rawValue, semantics.rdfTermType, semantics.rdfDatatype),
    };
  }

  private async readTripleComponentMetadata(
    tripleId: string,
    component: 'subject' | 'predicate' | 'object',
    storedValue: ExpandedTripleValue | Awaited<ReturnType<ValueReadService['readValue']>>,
  ): Promise<RdfTermSemantics> {
    const metadataSubjectUri = getTripleComponentMetadataSubjectUri(tripleId, component);
    const metadataSubjectIds = await this.valueLookupService.findMatchingValueListIds({
      type: 'uri',
      value: metadataSubjectUri,
    });

    if (metadataSubjectIds.length === 0) {
      return inferRdfSemanticsFromStoredValue(storedValue);
    }

    const rdfTermKindValue = await this.readMetadataObjectUri(metadataSubjectIds, RDF_TERM_KIND_PREDICATE_URI);
    const rdfDatatypeValue = await this.readMetadataObjectUri(metadataSubjectIds, RDF_DATATYPE_PREDICATE_URI);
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
  ): Promise<string | undefined> {
    const predicateValueListIds = await this.valueLookupService.findMatchingValueListIds({
      type: 'uri',
      value: predicateUri,
    });

    if (predicateValueListIds.length === 0) {
      return undefined;
    }

    const triples = await this.tripleRepository.findByFilters({
      subjectValueListIds,
      predicateValueListIds,
      limit: 1,
      offset: 0,
    });

    const triple = triples[0];

    if (!triple) {
      return undefined;
    }

    const objectValue = await this.valueReadService.readValue(triple.objectValueListId);

    return typeof objectValue.rawValue === 'string' ? objectValue.rawValue : undefined;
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

function isPreparedBatchFailure(item: TripleBatchPreparedItem): item is TripleBatchPreparedFailureItem {
  return 'error' in item;
}

function toBatchItemError(error: unknown): TripleBatchItemError {
  if (error instanceof HttpException) {
    return {
      statusCode: error.getStatus(),
      message: resolveHttpExceptionMessage(error),
    };
  }

  if (error instanceof Error) {
    return {
      statusCode: 500,
      message: error.message,
    };
  }

  return {
    statusCode: 500,
    message: 'Unexpected batch processing error',
  };
}

function toHttpException(error: TripleBatchItemError): HttpException {
  if (error.statusCode >= 500) {
    return new InternalServerErrorException(error.message);
  }

  return new BadRequestException(error.message);
}

function resolveHttpExceptionMessage(error: HttpException): string {
  const response = error.getResponse();

  if (typeof response === 'string') {
    return response;
  }

  if (typeof response === 'object' && response !== null && 'message' in response) {
    const message = (response as { message?: unknown }).message;

    if (Array.isArray(message)) {
      return message.join('; ');
    }

    if (typeof message === 'string') {
      return message;
    }
  }

  return error.message;
}
