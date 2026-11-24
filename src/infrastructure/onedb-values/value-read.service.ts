import { Inject, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { normalizeOneDbId } from './one-db-value.db.util';
import { getOneDbValueMappingByDataTypeId } from './one-db-value.mapping';
import { OneDbValueRepository, type StoredValueRow } from './one-db-value.repository';
import type { OneDbValueMapping, StoredPrimitiveValue, SupportedPrimitiveValue, ValueReadResult } from './one-db-value.types';
import { dateTimeFromStoredTimestamp } from '../../domain/lexical/date-time';

@Injectable()
export class ValueReadService {
  constructor(
    @Inject(OneDbValueRepository)
    private readonly valueRepository: OneDbValueRepository,
  ) {}

  async readValue(
    valueListIdInput: string | number | bigint,
    executor?: QueryExecutor,
  ): Promise<ValueReadResult> {
    const valueListId = normalizeOneDbId(valueListIdInput, 'valueList.id');
    const valueListRow = executor
      ? await this.valueRepository.findValueListByIdInExecutor(valueListId, executor)
      : await this.valueRepository.findValueListById(valueListId);

    if (!valueListRow) {
      throw new NotFoundException(`valueList record ${valueListId} was not found`);
    }

    const mapping = getOneDbValueMappingByDataTypeId(valueListRow.dataTypeId);

    if (!mapping) {
      throw new InternalServerErrorException(
        `Unsupported OneDB dataTypeId ${valueListRow.dataTypeId} for valueList ${valueListId}`,
      );
    }

    const stored = await this.valueRepository.findStoredValueById(
      mapping,
      valueListRow.valueId,
      executor,
    );

    if (stored === null) {
      throw new InternalServerErrorException(
        `Inconsistent OneDB valueList reference: ${valueListId} -> ${mapping.tableName}.${valueListRow.valueId}`,
      );
    }

    return toValueReadResult(valueListId, mapping, stored);
  }

  async readValues(
    valueListIdsInput: readonly (string | number | bigint)[],
    executor?: QueryExecutor,
  ): Promise<ValueReadResult[]> {
    const valueListIds = [...new Set(valueListIdsInput.map((id) => normalizeOneDbId(id, 'valueList.id')))];
    const valueListRows = await this.valueRepository.findValueListsByIds(valueListIds, executor);
    const rowsById = new Map(valueListRows.map((row) => [row.id!, row]));
    const valuesByMapping = new Map<number, string[]>();

    for (const valueListId of valueListIds) {
      const row = rowsById.get(valueListId);
      if (!row) {
        throw new NotFoundException(`valueList record ${valueListId} was not found`);
      }
      const valueIds = valuesByMapping.get(row.dataTypeId) ?? [];
      valueIds.push(row.valueId);
      valuesByMapping.set(row.dataTypeId, valueIds);
    }

    const storedValues = new Map<string, StoredValueRow>();
    const readTable = async ([dataTypeId, valueIds]: [number, string[]]): Promise<void> => {
      const mapping = getOneDbValueMappingByDataTypeId(dataTypeId);
      if (!mapping) {
        throw new InternalServerErrorException(`Unsupported OneDB dataTypeId ${dataTypeId}`);
      }
      const values = await this.valueRepository.findStoredValuesByIds(
        mapping,
        [...new Set(valueIds)],
        executor,
      );
      for (const value of values) {
        storedValues.set(`${dataTypeId}:${value.id}`, value);
      }
    };
    // One query per typed value table. The pool runs them side by side, each on a connection of
    // its own. Any other executor, such as a transaction's client, runs one query at a time (pg
    // queues an overlapping query and deprecates that), so there they run one after the other.
    if (executor === undefined || executor instanceof DatabaseService) {
      await Promise.all([...valuesByMapping].map(readTable));
    } else {
      for (const entry of valuesByMapping) await readTable(entry);
    }

    return valueListIds.map((valueListId) => {
      const row = rowsById.get(valueListId)!;
      const mapping = getOneDbValueMappingByDataTypeId(row.dataTypeId);
      if (!mapping) {
        throw new InternalServerErrorException(`Unsupported OneDB dataTypeId ${row.dataTypeId} for valueList ${valueListId}`);
      }
      const stored = storedValues.get(`${row.dataTypeId}:${row.valueId}`);
      if (stored === undefined) {
        throw new InternalServerErrorException(`Inconsistent OneDB valueList reference: ${valueListId} -> ${mapping.tableName}.${row.valueId}`);
      }
      return toValueReadResult(valueListId, mapping, stored);
    });
  }
}

function toValueReadResult(valueListId: string, mapping: OneDbValueMapping, stored: StoredValueRow): ValueReadResult {
  return {
    valueListId,
    dataTypeId: mapping.dataTypeId,
    dataType: mapping.dataType,
    rawValue: normalizeReadValue(mapping.dataType, stored.value),
    ...(mapping.qualifier && stored.qualifier !== undefined ? { [mapping.qualifier.field]: stored.qualifier } : {}),
  };
}

function normalizeReadValue(
  dataType: ValueReadResult['dataType'],
  rawValue: StoredPrimitiveValue,
): SupportedPrimitiveValue {
  switch (dataType) {
    case 'dtDate':
      return normalizeDateReadValue(rawValue);
    case 'dtTime':
      return normalizeTimeReadValue(rawValue);
    case 'dtDateTime':
      return normalizeDateTimeReadValue(rawValue);
    case 'dtBinary':
      return normalizeBinaryReadValue(rawValue);
    default:
      if (rawValue instanceof Date) {
        return rawValue.toISOString();
      }

      if (Buffer.isBuffer(rawValue)) {
        throw new InternalServerErrorException(`Unexpected binary value returned for ${dataType}`);
      }

      return rawValue;
  }
}

function normalizeDateReadValue(rawValue: StoredPrimitiveValue): string {
  if (typeof rawValue === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawValue)) {
      throw new InternalServerErrorException('dtDate values must round-trip as YYYY-MM-DD strings');
    }

    return rawValue;
  }

  throw new InternalServerErrorException('dtDate values must round-trip as YYYY-MM-DD strings');
}

function normalizeTimeReadValue(rawValue: StoredPrimitiveValue): string {
  if (typeof rawValue !== 'string') {
    throw new InternalServerErrorException('dtTime values must round-trip as strings');
  }

  const normalizedValue = rawValue.trim();

  if (!/^\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(normalizedValue)) {
    throw new InternalServerErrorException('dtTime values must round-trip as time strings');
  }

  return normalizedValue;
}

/**
 * The stored `timestamp`, in UTC, as an `xsd:dateTime`. `DatabaseService` reads it as PostgreSQL's
 * text: a `Date` that node-postgres would build from it goes through the process's local time, which
 * moves the instants in a daylight-saving gap and loses the microseconds.
 */
function normalizeDateTimeReadValue(rawValue: StoredPrimitiveValue): string {
  const dateTime = typeof rawValue === 'string' ? dateTimeFromStoredTimestamp(rawValue) : undefined;

  if (dateTime === undefined) {
    throw new InternalServerErrorException('dtDateTime values must round-trip as timestamp text in UTC');
  }

  return dateTime;
}

function normalizeBinaryReadValue(rawValue: StoredPrimitiveValue): string {
  if (Buffer.isBuffer(rawValue)) {
    return rawValue.toString('hex').toUpperCase();
  }

  if (typeof rawValue === 'string' && rawValue.startsWith('\\x')) {
    return rawValue.slice(2).toUpperCase();
  }

  throw new InternalServerErrorException('dtBinary values must round-trip as Buffer or bytea text');
}
