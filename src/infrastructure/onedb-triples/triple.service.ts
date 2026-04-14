import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';

import { DatabaseService } from '../db/database.service';
import type { ValueStorageInput } from '../onedb-values/one-db-value.types';
import { ValueLookupService } from '../onedb-values/value-lookup.service';
import { ValueReadService } from '../onedb-values/value-read.service';
import { ValueStorageService } from '../onedb-values/value-storage.service';
import { TripleRepository } from './triple.repository';
import type {
  TripleCreateInput,
  TripleFilterInput,
  ExpandedTriple,
  TripleRawDatatypes,
  TripleRawDatatype,
  TripleRawValue,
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
    return this.createTripleFromRawValues(
      input.subject.value,
      input.predicate.value,
      input.object.value,
      {
        subject: input.subject.type,
        predicate: input.predicate.type,
        object: input.object.type,
      },
    );
  }

  async createTripleFromRawValues(
    subject: TripleRawValue,
    predicate: TripleRawValue,
    object: TripleRawValue,
    theirDatatypes: TripleRawDatatypes,
  ): Promise<ExpandedTriple> {
    const tripleId = await this.databaseService.transaction(async (executor) => {
      const subjectValueListId = await this.valueStorageService.storeValueInTransaction(
        executor,
        toValueStorageInput(theirDatatypes.subject, subject, 'subject'),
      );
      const predicateValueListId = await this.valueStorageService.storeValueInTransaction(
        executor,
        toValueStorageInput(theirDatatypes.predicate, predicate, 'predicate'),
      );
      const objectValueListId = await this.valueStorageService.storeValueInTransaction(
        executor,
        toValueStorageInput(theirDatatypes.object, object, 'object'),
      );

      return this.tripleRepository.insertTriple(
        subjectValueListId,
        predicateValueListId,
        objectValueListId,
        executor,
      );
    });

    const storedTriple = await this.tripleRepository.findTripleById(tripleId);

    if (!storedTriple) {
      throw new InternalServerErrorException(`Inserted Triple ${tripleId} could not be read back`);
    }

    return this.expandTriple(storedTriple);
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

  async findExpandedTriples(filters: TripleFilterInput): Promise<ExpandedTriple[]> {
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
      return [];
    }

    const triples = await this.tripleRepository.findByFilters({
      ...(filters.tripleId ? { tripleId: filters.tripleId } : {}),
      ...(subjectValueListIds ? { subjectValueListIds } : {}),
      ...(predicateValueListIds ? { predicateValueListIds } : {}),
      ...(objectValueListIds ? { objectValueListIds } : {}),
      limit: filters.limit,
      offset: filters.offset,
    });

    return Promise.all(triples.map((triple) => this.expandTriple(triple)));
  }

  private async expandTriple(triple: TripleRecord): Promise<ExpandedTriple> {
    const [subject, predicate, object] = await Promise.all([
      this.valueReadService.readValue(triple.subjectValueListId),
      this.valueReadService.readValue(triple.predicateValueListId),
      this.valueReadService.readValue(triple.objectValueListId),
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
    case 'integer':
      if (typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(`${position} must be a number or bigint for datatype integer`);
      }

      return { type: 'integer', value };
    case 'numeric':
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new BadRequestException(
          `${position} must be a string, number or bigint for datatype numeric`,
        );
      }

      return { type: 'numeric', value };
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
