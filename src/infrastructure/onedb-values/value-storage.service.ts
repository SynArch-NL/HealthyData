import { Inject, Injectable } from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { isUniqueViolation } from '../db/sql-state.util';
import { resolveOneDbWriteMapping } from './one-db-value.mapping';
import { OneDbValueRepository } from './one-db-value.repository';
import type { ValueStorageInput } from './one-db-value.types';
import { ValueLookupService } from './value-lookup.service';

@Injectable()
export class ValueStorageService {
  constructor(
    @Inject(DatabaseService)
    private readonly databaseService: DatabaseService,
    @Inject(OneDbValueRepository)
    private readonly valueRepository: OneDbValueRepository,
    @Inject(ValueLookupService)
    private readonly valueLookupService: ValueLookupService,
  ) {}

  async storeValue(input: ValueStorageInput): Promise<string> {
    return this.databaseService.transaction((executor) => this.storeValueInTransaction(executor, input));
  }

  async storeValueInTransaction(
    executor: QueryExecutor,
    input: ValueStorageInput,
  ): Promise<string> {
    const existingValueListId = await this.valueLookupService.findReusableValueListId(input, executor);

    if (existingValueListId) {
      return existingValueListId;
    }

    const resolvedValue = resolveOneDbWriteMapping(input);

    const storedValueId = await this.insertTypedValueOrReuseExisting(
      executor,
      resolvedValue.mapping,
      resolvedValue.rawValue,
    );

    return this.insertValueListOrReuseExisting(
      executor,
      resolvedValue.mapping.dataTypeId,
      storedValueId,
    );
  }

  private async insertTypedValueOrReuseExisting(
    executor: QueryExecutor,
    mapping: Parameters<OneDbValueRepository['insertTypedValue']>[1],
    rawValue: Parameters<OneDbValueRepository['insertTypedValue']>[2],
  ): Promise<string> {
    try {
      return await this.valueRepository.insertTypedValue(executor, mapping, rawValue);
    } catch (error: unknown) {
      if (!isUniqueViolation(error, `uq_${mapping.tableName.toLowerCase()}_value`)) {
        throw error;
      }

      const existingValueId = await this.valueRepository.findTypedValueIdByExactValue(
        executor,
        mapping,
        rawValue,
      );

      if (!existingValueId) {
        throw error;
      }

      return existingValueId;
    }
  }

  private async insertValueListOrReuseExisting(
    executor: QueryExecutor,
    dataTypeId: number,
    valueId: string,
  ): Promise<string> {
    try {
      return await this.valueRepository.insertValueList(executor, dataTypeId, valueId);
    } catch (error: unknown) {
      if (!isUniqueViolation(error, 'uq_valuelist_datatype_valueid')) {
        throw error;
      }

      const existingValueList = await this.valueRepository.findValueListByDataTypeAndValueId(
        dataTypeId,
        valueId,
        executor,
      );

      if (!existingValueList?.id) {
        throw error;
      }

      return existingValueList.id;
    }
  }
}
