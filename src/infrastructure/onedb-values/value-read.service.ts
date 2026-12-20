import {
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';

import { DatabaseService, type QueryExecutor } from '../db/database.service';
import { normalizeOneDbId } from './one-db-value.db.util';
import { getOneDbValueMappingByDataTypeId, type ResolvedValueWrite } from './one-db-value.mapping';
import { OneDbValueRepository, type StoredValueRow } from './one-db-value.repository';
import type {
  OneDbValueMapping,
  StoredPrimitiveValue,
  SupportedPrimitiveValue,
  ValueColumnType,
  ValueReadResult,
} from './one-db-value.types';
import { LEXICAL_PATTERNS } from '../../domain/datatypes/lexical-patterns';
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

  /**
   * `plannedReadValue` for several values, with each float as PostgreSQL reads it back: one query
   * on `executor` for all of them, none without a float.
   */
  async plannedReadValues(
    resolved: readonly ResolvedValueWrite[],
    executor: QueryExecutor,
  ): Promise<ValueReadResult[]> {
    const floats = resolved.flatMap((value, index) =>
      value.mapping.columnType === 'real' && typeof value.rawValue === 'number'
        ? [{ index, value: value.rawValue }]
        : [],
    );
    const readBack = await this.valueRepository.readBackReals(
      executor,
      floats.map((float) => float.value),
    );
    const asReadBack = new Map(floats.map((float, position) => [float.index, readBack[position]!]));
    return resolved.map((value, index) =>
      plannedReadValue(
        asReadBack.has(index) ? { ...value, rawValue: asReadBack.get(index)! } : value,
      ),
    );
  }

  async readValues(
    valueListIdsInput: readonly (string | number | bigint)[],
    executor?: QueryExecutor,
  ): Promise<ValueReadResult[]> {
    const valueListIds = [
      ...new Set(valueListIdsInput.map((id) => normalizeOneDbId(id, 'valueList.id'))),
    ];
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
        throw new InternalServerErrorException(
          `Unsupported OneDB dataTypeId ${row.dataTypeId} for valueList ${valueListId}`,
        );
      }
      const stored = storedValues.get(`${row.dataTypeId}:${row.valueId}`);
      if (stored === undefined) {
        throw new InternalServerErrorException(
          `Inconsistent OneDB valueList reference: ${valueListId} -> ${mapping.tableName}.${row.valueId}`,
        );
      }
      return toValueReadResult(valueListId, mapping, stored);
    });
  }
}

/**
 * What reading a value back gives once it is stored, computed from what the mapping writes
 * (`resolveOneDbWriteMapping`). A dry run of a transaction validates these, so that it judges what
 * the commit stores and reads back (#121). Every column returns what was written, apart from a
 * `real`, whose read-back `plannedReadValues` asks the database for, and text with a lone
 * surrogate: node-postgres encodes it as UTF-8 with U+FFFD in its place (#176), as `asStoredText`
 * does.
 */
export function plannedReadValue(resolved: ResolvedValueWrite): ValueReadResult {
  const { mapping, qualifier } = resolved;
  const rawValue =
    typeof resolved.rawValue === 'string' ? asStoredText(resolved.rawValue) : resolved.rawValue;
  return toValueReadResult('planned', mapping, {
    value: rawValue as StoredPrimitiveValue,
    ...(qualifier !== undefined ? { qualifier: asStoredText(qualifier) } : {}),
  } as StoredValueRow);
}

/** Text as PostgreSQL receives it from node-postgres: UTF-8, with U+FFFD for a lone surrogate. */
function asStoredText(text: string): string {
  return Buffer.from(text, 'utf8').toString('utf8');
}

function toValueReadResult(
  valueListId: string,
  mapping: OneDbValueMapping,
  stored: StoredValueRow,
): ValueReadResult {
  return {
    valueListId,
    dataTypeId: mapping.dataTypeId,
    dataType: mapping.dataType,
    rawValue: normalizeReadValue(mapping, stored.value),
    ...(mapping.qualifier && stored.qualifier !== undefined
      ? { [mapping.qualifier.field]: stored.qualifier }
      : {}),
  };
}

/**
 * What a column returns, as HD returns it: by the column's type, as the storage mapping writes it
 * (#140). A date, time, timestamp, binary and floating-point column reads back in another form.
 */
const READ_VALUES: Partial<
  Record<
    ValueColumnType,
    (rawValue: StoredPrimitiveValue, tableName: string) => SupportedPrimitiveValue
  >
> = {
  date: normalizeDateReadValue,
  time: normalizeTimeReadValue,
  timestamp: normalizeDateTimeReadValue,
  bytea: normalizeBinaryReadValue,
  real: normalizeFloatingPointReadValue,
  'double precision': normalizeFloatingPointReadValue,
};

function normalizeReadValue(
  mapping: OneDbValueMapping,
  rawValue: StoredPrimitiveValue,
): SupportedPrimitiveValue {
  const read = READ_VALUES[mapping.columnType];
  if (read) {
    return read(rawValue, mapping.tableName);
  }

  if (rawValue instanceof Date) {
    return rawValue.toISOString();
  }

  if (Buffer.isBuffer(rawValue)) {
    throw new InternalServerErrorException(
      `Unexpected binary value returned for ${mapping.dataType}`,
    );
  }

  return rawValue;
}

/**
 * A stored float or double. HD stores finite values only, but a value that an earlier version
 * stored as infinity (#182) reads back in the canonical XSD form, `INF` or `-INF`, not as
 * JavaScript's `Infinity`, which is no XSD lexical form.
 */
function normalizeFloatingPointReadValue(rawValue: StoredPrimitiveValue): SupportedPrimitiveValue {
  if (rawValue === Number.POSITIVE_INFINITY) return 'INF';
  if (rawValue === Number.NEGATIVE_INFINITY) return '-INF';
  if (rawValue instanceof Date || Buffer.isBuffer(rawValue)) {
    throw new InternalServerErrorException('Floating-point values must round-trip as numbers');
  }

  return rawValue;
}

function normalizeDateReadValue(rawValue: StoredPrimitiveValue, tableName: string): string {
  const date = typeof rawValue === 'string' ? dateFromStoredDate(rawValue) : undefined;

  if (date !== undefined) {
    return date;
  }

  throw new InternalServerErrorException(
    `${tableName} values must round-trip as YYYY-MM-DD strings`,
  );
}

function normalizeTimeReadValue(rawValue: StoredPrimitiveValue, tableName: string): string {
  if (typeof rawValue !== 'string') {
    throw new InternalServerErrorException(`${tableName} values must round-trip as strings`);
  }

  const normalizedValue = rawValue.trim();

  if (!LEXICAL_PATTERNS.time.test(normalizedValue)) {
    throw new InternalServerErrorException(`${tableName} values must round-trip as time strings`);
  }

  return normalizedValue;
}

/**
 * The stored `timestamp`, in UTC, as an `xsd:dateTime`. `DatabaseService` reads it as PostgreSQL's
 * text: a `Date` that node-postgres would build from it goes through the process's local time,
 * which moves the instants in a daylight-saving gap and loses the microseconds.
 */
function normalizeDateTimeReadValue(rawValue: StoredPrimitiveValue, tableName: string): string {
  const dateTime = typeof rawValue === 'string' ? dateTimeFromStoredTimestamp(rawValue) : undefined;

  if (dateTime === undefined) {
    throw new InternalServerErrorException(
      `${tableName} values must round-trip as timestamp text in UTC`,
    );
  }

  return dateTime;
}

function normalizeBinaryReadValue(rawValue: StoredPrimitiveValue, tableName: string): string {
  if (Buffer.isBuffer(rawValue)) {
    return rawValue.toString('hex').toUpperCase();
  }

  if (typeof rawValue === 'string' && rawValue.startsWith('\\x')) {
    return rawValue.slice(2).toUpperCase();
  }

  throw new InternalServerErrorException(
    `${tableName} values must round-trip as Buffer or bytea text`,
  );
}
