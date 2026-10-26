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
