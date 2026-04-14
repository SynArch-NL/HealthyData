import { Inject, Injectable } from '@nestjs/common';

import {
  getOneDbValueMappingByDataTypeId,
  resolveOneDbWriteMapping,
} from './one-db-value.mapping';
import { OneDbValueRepository } from './one-db-value.repository';
import type { ValueStorageInput } from './one-db-value.types';

@Injectable()
export class ValueLookupService {
  constructor(
    @Inject(OneDbValueRepository)
    private readonly valueRepository: OneDbValueRepository,
  ) {}

  async findMatchingValueListIds(input: ValueStorageInput): Promise<string[]> {
    const lookups = resolveLookupMappings(input);
    const collectedIds = new Set<string>();

    for (const lookup of lookups) {
      const matchingIds = await this.valueRepository.findValueListIdsByExactValue(
        lookup.dataTypeId,
        lookup.tableName,
        lookup.rawValue,
      );

      for (const valueListId of matchingIds) {
        collectedIds.add(valueListId);
      }
    }

    return [...collectedIds].sort(compareNumericIds);
  }
}

interface LookupMapping {
  dataTypeId: number;
  tableName: string;
  rawValue: string | number | boolean;
}

function resolveLookupMappings(input: ValueStorageInput): LookupMapping[] {
  const resolvedWrite = resolveOneDbWriteMapping(input);

  switch (input.type) {
    case 'boolean':
    case 'numeric':
      return [
        {
          dataTypeId: resolvedWrite.mapping.dataTypeId,
          tableName: resolvedWrite.mapping.tableName,
          rawValue: resolvedWrite.rawValue,
        },
      ];
    case 'integer':
      return [1, 2, 3, 4]
        .map((dataTypeId) => getOneDbValueMappingByDataTypeId(dataTypeId))
        .filter(isDefined)
        .map((mapping) => ({
          dataTypeId: mapping.dataTypeId,
          tableName: mapping.tableName,
          rawValue: String(resolvedWrite.rawValue),
        }));
    case 'string':
    case 'uri':
      return [12, 13, 14, 15, 16]
        .map((dataTypeId) => getOneDbValueMappingByDataTypeId(dataTypeId))
        .filter(isDefined)
        .map((mapping) => ({
          dataTypeId: mapping.dataTypeId,
          tableName: mapping.tableName,
          rawValue: String(input.value),
        }));
  }
}

function compareNumericIds(left: string, right: string): number {
  const leftId = BigInt(left);
  const rightId = BigInt(right);

  if (leftId < rightId) {
    return -1;
  }

  if (leftId > rightId) {
    return 1;
  }

  return 0;
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}
