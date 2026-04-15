import { Inject, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';

import { getOneDbValueMappingByDataTypeId } from './one-db-value.mapping';
import { OneDbValueRepository } from './one-db-value.repository';
import { normalizeOneDbId } from './one-db-value.db.util';
import type { StoredPrimitiveValue, SupportedPrimitiveValue, ValueReadResult } from './one-db-value.types';

@Injectable()
export class ValueReadService {
  constructor(
    @Inject(OneDbValueRepository)
    private readonly valueRepository: OneDbValueRepository,
  ) {}

  async readValue(valueListIdInput: string | number | bigint): Promise<ValueReadResult> {
    const valueListId = normalizeOneDbId(valueListIdInput, 'valueList.id');
    const valueListRow = await this.valueRepository.findValueListById(valueListId);

    if (!valueListRow) {
      throw new NotFoundException(`valueList record ${valueListId} was not found`);
    }

    const mapping = getOneDbValueMappingByDataTypeId(valueListRow.dataTypeId);

    if (!mapping) {
      throw new InternalServerErrorException(
        `Unsupported OneDB dataTypeId ${valueListRow.dataTypeId} for valueList ${valueListId}`,
      );
    }

    const rawValue = await this.valueRepository.findStoredValueById(mapping, valueListRow.valueId);

    if (rawValue === null) {
      throw new InternalServerErrorException(
        `Inconsistent OneDB valueList reference: ${valueListId} -> ${mapping.tableName}.${valueListRow.valueId}`,
      );
    }

    return {
      valueListId,
      dataTypeId: mapping.dataTypeId,
      dataType: mapping.dataType,
      rawValue: normalizeReadValue(mapping.dataType, rawValue),
    };
  }
}

function normalizeReadValue(
  dataType: ValueReadResult['dataType'],
  rawValue: StoredPrimitiveValue,
): SupportedPrimitiveValue {
  if (dataType !== 'dtDateTime') {
    if (rawValue instanceof Date) {
      return rawValue.toISOString();
    }

    return rawValue;
  }

  return normalizeDateTimeReadValue(rawValue);
}

function normalizeDateTimeReadValue(rawValue: StoredPrimitiveValue): string {
  if (rawValue instanceof Date) {
    return new Date(
      Date.UTC(
        rawValue.getFullYear(),
        rawValue.getMonth(),
        rawValue.getDate(),
        rawValue.getHours(),
        rawValue.getMinutes(),
        rawValue.getSeconds(),
        rawValue.getMilliseconds(),
      ),
    ).toISOString();
  }

  if (typeof rawValue !== 'string') {
    throw new InternalServerErrorException('dtDateTime values must round-trip as string or Date');
  }

  const normalizedSource = rawValue.includes('T') ? rawValue : rawValue.replace(' ', 'T');
  const parsed = new Date(`${normalizedSource}Z`);

  if (Number.isNaN(parsed.getTime())) {
    throw new InternalServerErrorException('dtDateTime values must be parseable as UTC date-time values');
  }

  return parsed.toISOString();
}
