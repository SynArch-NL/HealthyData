import { Inject, Injectable } from '@nestjs/common';

import type { QueryExecutor } from '../db/database.service';
import { resolveOneDbWriteMapping } from './one-db-value.mapping';
import { OneDbValueRepository } from './one-db-value.repository';
import type { ValueStorageInput } from './one-db-value.types';

@Injectable()
export class ValueLookupService {
  constructor(
    @Inject(OneDbValueRepository)
    private readonly valueRepository: OneDbValueRepository,
  ) {}

  async findMatchingValueListIds(
    input: ValueStorageInput,
    executor?: QueryExecutor,
  ): Promise<string[]> {
    const lookup = resolveOneDbWriteMapping(input);

    return this.valueRepository.findValueListIdsByExactValue(
      lookup.mapping,
      lookup.rawValue,
      lookup.qualifier,
      executor,
    );
  }

  /**
   * The valueList IDs of each input, as `findMatchingValueListIds` gives them for one, with one
   * statement per value table however many inputs there are.
   */
  async findMatchingValueListIdsOfEach(
    inputs: readonly ValueStorageInput[],
    executor?: QueryExecutor,
  ): Promise<string[][]> {
    const lookups = inputs.map((input) => resolveOneDbWriteMapping(input));
    const result = inputs.map((): string[] => []);
    const byDataType = new Map<number, number[]>();
    for (const [index, lookup] of lookups.entries()) {
      const indexes = byDataType.get(lookup.mapping.dataTypeId) ?? [];
      indexes.push(index);
      byDataType.set(lookup.mapping.dataTypeId, indexes);
    }
    // One table after the other: the executor can be a transaction's client.
    for (const indexes of byDataType.values()) {
      const mapping = lookups[indexes[0]!]!.mapping;
      const ids = await this.valueRepository.findValueListIdsByExactValues(
        mapping,
        indexes.map((index) => {
          const lookup = lookups[index]!;
          return {
            rawValue: lookup.rawValue,
            ...(lookup.qualifier !== undefined ? { qualifier: lookup.qualifier } : {}),
          };
        }),
        executor,
      );
      for (const [position, index] of indexes.entries()) result[index] = ids[position] ?? [];
    }
    return result;
  }

  async findReusableValueListId(
    input: ValueStorageInput,
    executor: QueryExecutor,
  ): Promise<string | null> {
    const lookup = resolveOneDbWriteMapping(input);
    const matchingValueListIds = await this.valueRepository.findValueListIdsByExactValue(
      lookup.mapping,
      lookup.rawValue,
      lookup.qualifier,
      executor,
    );

    if (matchingValueListIds.length > 0) {
      return matchingValueListIds[0] ?? null;
    }

    const matchingTypedValueIds = await this.valueRepository.findStoredValueIdsByExactValue(
      lookup.mapping,
      lookup.rawValue,
      lookup.qualifier,
      executor,
    );

    for (const typedValueId of matchingTypedValueIds) {
      const valueList = await this.valueRepository.findValueListByDataTypeAndValueId(
        lookup.mapping.dataTypeId,
        typedValueId,
        executor,
      );

      if (valueList?.id) {
        return valueList.id;
      }
    }

    return null;
  }
}
