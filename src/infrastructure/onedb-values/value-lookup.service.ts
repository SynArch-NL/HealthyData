import { Inject, Injectable } from '@nestjs/common';

import type { QueryExecutor } from '../db/database.service';
import {
  getOneDbValueMappingByDataTypeId,
  resolveOneDbWriteMapping,
} from './one-db-value.mapping';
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
    const lookups = resolveLookupMappings(input);
    const collectedIds = new Set<string>();

    for (const lookup of lookups) {
      const matchingIds = await this.valueRepository.findValueListIdsByExactValue(
        lookup.dataTypeId,
        lookup.tableName,
        lookup.rawValue,
        executor,
      );

      for (const valueListId of matchingIds) {
        collectedIds.add(valueListId);
      }
    }

    return [...collectedIds].sort(compareNumericIds);
  }

  async findReusableValueListId(
    input: ValueStorageInput,
    executor: QueryExecutor,
  ): Promise<string | null> {
    const lookups = resolveLookupMappings(input);

    for (const lookup of lookups) {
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
    }

    return null;
  }
}

interface LookupMapping {
  dataTypeId: number;
  tableName: string;
  rawValue: OneDbWriteValue;
}

function resolveLookupMappings(input: ValueStorageInput): LookupMapping[] {
  const resolvedWrite = resolveOneDbWriteMapping(input);

  switch (input.type) {
    case 'boolean':
    case 'date':
    case 'dateTime':
    case 'double':
    case 'float':
    case 'hexBinary':
    case 'numeric':
      return [
        {
          dataTypeId: resolvedWrite.mapping.dataTypeId,
          tableName: resolvedWrite.mapping.tableName,
          rawValue: resolvedWrite.rawValue,
        },
      ];
    case 'integer':
      return resolveIntegerLookupTypeIds(input.value)
        .map((dataTypeId) => getOneDbValueMappingByDataTypeId(dataTypeId))
        .filter(isDefined)
        .map((mapping) => ({
          dataTypeId: mapping.dataTypeId,
          tableName: mapping.tableName,
          rawValue: String(resolvedWrite.rawValue),
        }));
    case 'string':
    case 'uri':
      return resolveTextLookupTypeIds(input.value)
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

function resolveIntegerLookupTypeIds(value: number | bigint): number[] {
  const normalizedValue = typeof value === 'bigint' ? value : BigInt(value);
  const lookupIds: number[] = [];

  if (normalizedValue >= 0n && normalizedValue <= 255n) {
    lookupIds.push(1);
  }

  if (normalizedValue >= -32768n && normalizedValue <= 32767n) {
    lookupIds.push(2);
  }

  if (normalizedValue >= -2147483648n && normalizedValue <= 2147483647n) {
    lookupIds.push(3);
  }

  lookupIds.push(4);

  return lookupIds;
}

function resolveTextLookupTypeIds(value: string): number[] {
  const lookupIds: number[] = [];
  const isAscii = isAsciiText(value);

  if (value.length === 10) {
    if (isAscii) {
      lookupIds.push(12);
    }

    lookupIds.push(14);
  }

  if (value.length <= 256) {
    if (isAscii) {
      lookupIds.push(13);
    }

    lookupIds.push(15);
  }

  lookupIds.push(16);

  return [...new Set(lookupIds)];
}

function isAsciiText(value: string): boolean {
  for (const character of value) {
    if (character.charCodeAt(0) > 0x7f) {
      return false;
    }
  }

  return true;
}
