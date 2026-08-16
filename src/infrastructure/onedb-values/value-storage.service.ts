import { Inject, Injectable } from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { isUniqueViolation } from '../db/sql-state.util';
import { resolveOneDbWriteMapping } from './one-db-value.mapping';
import { OneDbValueRepository } from './one-db-value.repository';
import type { OneDbWriteValue, ValueStorageInput } from './one-db-value.types';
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

  async storeValuesInTransaction(
    executor: QueryExecutor,
    inputs: readonly ValueStorageInput[],
  ): Promise<string[]> {
    const resolved = inputs.map((input) => resolveOneDbWriteMapping(input));
    const byDataType = new Map<number, Map<string, { rawValue: OneDbWriteValue; indexes: number[] }>>();

    for (const [index, value] of resolved.entries()) {
      const key = `${typeof value.rawValue}\u0000${Buffer.isBuffer(value.rawValue) ? value.rawValue.toString('hex') : String(value.rawValue)}`;
      const values = byDataType.get(value.mapping.dataTypeId) ?? new Map();
      const entry = values.get(key) ?? { rawValue: value.rawValue, indexes: [] };
      entry.indexes.push(index);
      values.set(key, entry);
      byDataType.set(value.mapping.dataTypeId, values);
    }

    const storedIds = new Array<string>(inputs.length);
    for (const [dataTypeId, values] of byDataType) {
      const mapping = resolved.find((value) => value.mapping.dataTypeId === dataTypeId)!.mapping;
      const entries = [...values.values()];
      const typedValues = await this.valueRepository.insertTypedValues(executor, mapping, entries.map((entry) => entry.rawValue));
      const typedValueIds = new Map(typedValues.map((value) => [
        `${typeof value.value}\u0000${Buffer.isBuffer(value.value) ? value.value.toString('hex') : String(value.value)}`,
        value.id,
      ]));
      const valueListRows = await this.valueRepository.insertValueLists(executor, dataTypeId, typedValues.map((value) => value.id));
      const valueListIds = new Map(valueListRows.map((value) => [value.valueId, value.id]));
      for (const entry of entries) {
        const key = `${typeof entry.rawValue}\u0000${Buffer.isBuffer(entry.rawValue) ? entry.rawValue.toString('hex') : String(entry.rawValue)}`;
        const typedValueId = typedValueIds.get(key)!;
        const valueListId = valueListIds.get(typedValueId)!;
        for (const index of entry.indexes) storedIds[index] = valueListId;
      }
    }

    return storedIds;
  }

  private async insertTypedValueOrReuseExisting(
    executor: QueryExecutor,
    mapping: Parameters<OneDbValueRepository['insertTypedValue']>[1],
    rawValue: OneDbWriteValue,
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
