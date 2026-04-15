import { Inject, Injectable } from '@nestjs/common';

import type { QueryExecutor } from '../db/database.service';
import { resolveOneDbWriteMapping } from './one-db-value.mapping';
import { OneDbValueRepository } from './one-db-value.repository';
import type { OneDbWriteValue, ValueStorageInput } from './one-db-value.types';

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
    const lookup = resolveLookupMapping(input);

    return this.valueRepository.findValueListIdsByExactValue(
      lookup.dataTypeId,
      lookup.tableName,
      lookup.rawValue,
      executor,
    );
  }

  async findReusableValueListId(
    input: ValueStorageInput,
    executor: QueryExecutor,
  ): Promise<string | null> {
    const lookup = resolveLookupMapping(input);
    const matchingValueListIds = await this.valueRepository.findValueListIdsByExactValue(
      lookup.dataTypeId,
      lookup.tableName,
      lookup.rawValue,
      executor,
    );

    if (matchingValueListIds.length > 0) {
      return matchingValueListIds[0] ?? null;
    }

    const matchingTypedValueIds = await this.valueRepository.findStoredValueIdsByExactValue(
      lookup.dataTypeId,
      lookup.tableName,
      lookup.rawValue,
      executor,
    );

    for (const typedValueId of matchingTypedValueIds) {
      const valueList = await this.valueRepository.findValueListByDataTypeAndValueId(
        lookup.dataTypeId,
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

interface LookupMapping {
  dataTypeId: number;
  tableName: string;
  rawValue: OneDbWriteValue;
}

function resolveLookupMapping(input: ValueStorageInput): LookupMapping {
  const resolvedWrite = resolveOneDbWriteMapping(input);

  return {
    dataTypeId: resolvedWrite.mapping.dataTypeId,
    tableName: resolvedWrite.mapping.tableName,
    rawValue: resolvedWrite.rawValue,
  };
}
