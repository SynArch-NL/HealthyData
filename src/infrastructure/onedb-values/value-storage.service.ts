import { Inject, Injectable } from '@nestjs/common';

import type { QueryExecutor } from '../db/database.service';
import { resolveOneDbWriteMapping } from './one-db-value.mapping';
import { OneDbValueRepository } from './one-db-value.repository';
import type { OneDbWriteValue, ValueStorageInput } from './one-db-value.types';
import { ValueLookupService } from './value-lookup.service';

@Injectable()
export class ValueStorageService {
  constructor(
    @Inject(OneDbValueRepository)
    private readonly valueRepository: OneDbValueRepository,
    @Inject(ValueLookupService)
    private readonly valueLookupService: ValueLookupService,
  ) {}

  async storeValueInTransaction(
    executor: QueryExecutor,
    input: ValueStorageInput,
  ): Promise<string> {
    const existingValueListId = await this.valueLookupService.findReusableValueListId(
      input,
      executor,
    );

    if (existingValueListId) {
      return existingValueListId;
    }

    const resolvedValue = resolveOneDbWriteMapping(input);

    // The repository reuses an existing value itself.
    const storedValueId = await this.valueRepository.insertTypedValue(
      executor,
      resolvedValue.mapping,
      resolvedValue.rawValue,
      ...(resolvedValue.qualifier !== undefined ? [resolvedValue.qualifier] : []),
    );

    return this.valueRepository.insertValueList(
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
    const byDataType = new Map<
      number,
      Map<string, { rawValue: OneDbWriteValue; qualifier?: string; indexes: number[] }>
    >();

    for (const [index, value] of resolved.entries()) {
      const key = `${typeof value.rawValue}\u0000${Buffer.isBuffer(value.rawValue) ? value.rawValue.toString('hex') : String(value.rawValue)}\u0000${value.qualifier ?? ''}`;
      const values = byDataType.get(value.mapping.dataTypeId) ?? new Map();
      const entry = values.get(key) ?? {
        rawValue: value.rawValue,
        ...(value.qualifier !== undefined ? { qualifier: value.qualifier } : {}),
        indexes: [],
      };
      entry.indexes.push(index);
      values.set(key, entry);
      byDataType.set(value.mapping.dataTypeId, values);
    }

    const storedIds = new Array<string>(inputs.length);
    for (const [dataTypeId, values] of byDataType) {
      const mapping = resolved.find((value) => value.mapping.dataTypeId === dataTypeId)!.mapping;
      const entries = [...values.values()];
      const typedValues = await this.valueRepository.insertTypedValues(
        executor,
        mapping,
        entries.map((entry) => ({
          rawValue: entry.rawValue,
          ...(entry.qualifier !== undefined ? { qualifier: entry.qualifier } : {}),
        })),
      );
      const valueListRows = await this.valueRepository.insertValueLists(
        executor,
        dataTypeId,
        typedValues.map((value) => value.id),
      );
      const valueListIds = new Map(valueListRows.map((value) => [value.valueId, value.id]));
      for (const [entryIndex, entry] of entries.entries()) {
        const typedValueId = typedValues[entryIndex]?.id;
        if (!typedValueId) {
          throw new Error(`Bulk typed value insert did not return an ID for ${mapping.tableName}`);
        }
        const valueListId = valueListIds.get(typedValueId)!;
        for (const index of entry.indexes) storedIds[index] = valueListId;
      }
    }

    return storedIds;
  }
}
