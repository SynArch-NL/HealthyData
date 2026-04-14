import { BadRequestException, Inject, Injectable, InternalServerErrorException } from '@nestjs/common';

import { DatabaseService } from '../db/database.service';
import type { ValueStorageInput } from '../onedb-values/one-db-value.types';
import { ValueReadService } from '../onedb-values/value-read.service';
import { ValueStorageService } from '../onedb-values/value-storage.service';
import { TripleRepository } from './triple.repository';
import type {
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
    @Inject(ValueReadService)
    private readonly valueReadService: ValueReadService,
  ) {}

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
