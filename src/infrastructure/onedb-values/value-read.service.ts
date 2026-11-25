import { Inject, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { normalizeOneDbId } from './one-db-value.db.util';
import { getOneDbValueMappingByDataTypeId, type ResolvedValueWrite } from './one-db-value.mapping';
import { OneDbValueRepository, type StoredValueRow } from './one-db-value.repository';
import type { OneDbValueMapping, StoredPrimitiveValue, SupportedPrimitiveValue, ValueReadResult } from './one-db-value.types';
import { dateFromStoredDate, dateTimeFromStoredTimestamp } from '../../domain/lexical/date-time';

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

/**
 * What reading a value back gives once it is stored, computed from what the mapping writes
 * (`resolveOneDbWriteMapping`), without the database. A dry run of a transaction validates these,
 * so that it judges what the commit stores and reads back (#121). Every column returns what was
 * written, apart from a `real`: PostgreSQL writes it as the shortest decimal that is the same float,
 * and node-postgres parses that as a double.
 */
export function plannedReadValue(resolved: ResolvedValueWrite): ValueReadResult {
  const { mapping, rawValue, qualifier } = resolved;
  const stored = mapping.dataType === 'dtFloat' && typeof rawValue === 'number' ? shortestFloat32(rawValue) : rawValue;
  return toValueReadResult('planned', mapping, { value: stored as StoredPrimitiveValue, ...(qualifier !== undefined ? { qualifier } : {}) } as StoredValueRow);
}

/** The shortest decimal that rounds to the same 32-bit float, as PostgreSQL writes a `real`. */
function shortestFloat32(value: number): number {
  if (!Number.isFinite(value) || value === 0) return value;
  for (let digits = 1; digits <= 9; digits++) {
    const candidate = Number(value.toPrecision(digits));
    if (Math.fround(candidate) === value) return candidate;
  }
  return value;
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
  const date = typeof rawValue === 'string' ? dateFromStoredDate(rawValue) : undefined;

  if (date !== undefined) {
    return date;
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
