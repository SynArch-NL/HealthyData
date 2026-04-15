import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  getOneDbValueMappingByDataTypeId,
  ONE_DB_VALUE_MAPPINGS,
  resolveOneDbWriteMapping,
} from '../../src/infrastructure/onedb-values/one-db-value.mapping';

describe('OneDB value mapping', () => {
  it('exposes the supported OneDB datatype ids used by the typed-value layer', () => {
    expect(ONE_DB_VALUE_MAPPINGS).toEqual([
      { dataTypeId: 1, dataType: 'dtTinyInt', tableName: 'dtTinyInt' },
      { dataTypeId: 2, dataType: 'dtSmallInt', tableName: 'dtSmallInt' },
      { dataTypeId: 3, dataType: 'dtInt', tableName: 'dtInt' },
      { dataTypeId: 4, dataType: 'dtBigInt', tableName: 'dtBigInt' },
      { dataTypeId: 6, dataType: 'dtNumeric', tableName: 'dtNumeric' },
      { dataTypeId: 7, dataType: 'dtFloat', tableName: 'dtFloat' },
      { dataTypeId: 8, dataType: 'dtReal', tableName: 'dtReal' },
      { dataTypeId: 9, dataType: 'dtDate', tableName: 'dtDate' },
      { dataTypeId: 10, dataType: 'dtDateTime', tableName: 'dtDateTime' },
      { dataTypeId: 12, dataType: 'dtChar', tableName: 'dtChar' },
      { dataTypeId: 13, dataType: 'dtVarChar', tableName: 'dtVarChar' },
      { dataTypeId: 14, dataType: 'dtNChar', tableName: 'dtNChar' },
      { dataTypeId: 15, dataType: 'dtNVarChar', tableName: 'dtNVarChar' },
      { dataTypeId: 16, dataType: 'dtNVarCharMax', tableName: 'dtNVarCharMax' },
      { dataTypeId: 17, dataType: 'dtBit', tableName: 'dtBit' },
      { dataTypeId: 18, dataType: 'dtBinary', tableName: 'dtBinary' },
    ]);
  });

  it('maps ascii strings and uris to varchar-family tables', () => {
    expect(resolveOneDbWriteMapping({ type: 'string', value: 'abc' }).mapping.dataTypeId).toBe(13);
    expect(resolveOneDbWriteMapping({ type: 'string', value: 'abcdefghij' }).mapping.dataTypeId).toBe(
      12,
    );
    expect(
      resolveOneDbWriteMapping({ type: 'uri', value: 'https://example.org/patient/123' }).mapping
        .dataTypeId,
    ).toBe(13);
  });

  it('maps unicode strings to nchar/nvarchar-family tables', () => {
    expect(resolveOneDbWriteMapping({ type: 'string', value: 'zorgpad' }).mapping.dataTypeId).toBe(13);
    expect(resolveOneDbWriteMapping({ type: 'string', value: 'patiënt' }).mapping.dataTypeId).toBe(
      15,
    );
    expect(resolveOneDbWriteMapping({ type: 'string', value: 'übernachtß' }).mapping.dataTypeId).toBe(
      14,
    );
  });

  it('maps long strings to dtNVarCharMax', () => {
    const longText = 'x'.repeat(257);

    expect(resolveOneDbWriteMapping({ type: 'string', value: longText }).mapping.dataTypeId).toBe(16);
  });

  it('maps booleans to dtBit', () => {
    expect(resolveOneDbWriteMapping({ type: 'boolean', value: true }).mapping.dataTypeId).toBe(17);
  });

  it('maps explicit numeric inputs to dtNumeric', () => {
    expect(resolveOneDbWriteMapping({ type: 'numeric', value: '67890' }).mapping.dataTypeId).toBe(6);
  });

  it('maps explicit double and float inputs to the active floating-point dt tables', () => {
    expect(resolveOneDbWriteMapping({ type: 'double', value: '12.5' }).mapping.dataTypeId).toBe(7);
    expect(resolveOneDbWriteMapping({ type: 'double', value: '12.5' }).rawValue).toBe(12.5);
    expect(resolveOneDbWriteMapping({ type: 'float', value: '12.5' }).mapping.dataTypeId).toBe(8);
    expect(resolveOneDbWriteMapping({ type: 'float', value: '12.5' }).rawValue).toBe(Math.fround(12.5));
  });

  it('maps explicit date inputs to dtDate', () => {
    const resolved = resolveOneDbWriteMapping({
      type: 'date',
      value: '2026-04-15',
    });

    expect(resolved.mapping.dataTypeId).toBe(9);
    expect(resolved.rawValue).toBe('2026-04-15');
  });

  it('maps explicit dateTime inputs to dtDateTime and normalizes them to UTC storage format', () => {
    const resolved = resolveOneDbWriteMapping({
      type: 'dateTime',
      value: '2026-04-15T15:45:00+02:00',
    });

    expect(resolved.mapping.dataTypeId).toBe(10);
    expect(resolved.rawValue).toBe('2026-04-15 13:45:00.000');
  });

  it('normalizes numeric writes as exact strings', () => {
    expect(resolveOneDbWriteMapping({ type: 'numeric', value: 67890 }).rawValue).toBe('67890');
  });

  it('maps explicit hexBinary inputs to dtBinary', () => {
    const resolved = resolveOneDbWriteMapping({ type: 'hexBinary', value: '0a0B' });

    expect(resolved.mapping.dataTypeId).toBe(18);
    expect(Buffer.isBuffer(resolved.rawValue)).toBe(true);
    expect((resolved.rawValue as Buffer).toString('hex')).toBe('0a0b');
  });

  it('maps integers to the smallest fitting OneDB integer table', () => {
    expect(resolveOneDbWriteMapping({ type: 'integer', value: 42 }).mapping.dataTypeId).toBe(1);
    expect(resolveOneDbWriteMapping({ type: 'integer', value: 255 }).mapping.dataTypeId).toBe(1);
    expect(resolveOneDbWriteMapping({ type: 'integer', value: 256 }).mapping.dataTypeId).toBe(2);
    expect(resolveOneDbWriteMapping({ type: 'integer', value: -1 }).mapping.dataTypeId).toBe(2);
    expect(resolveOneDbWriteMapping({ type: 'integer', value: 32768 }).mapping.dataTypeId).toBe(3);
    expect(resolveOneDbWriteMapping({ type: 'integer', value: 2147483648 }).mapping.dataTypeId).toBe(4);
    expect(resolveOneDbWriteMapping({ type: 'integer', value: 9223372036854775807n }).mapping.dataTypeId).toBe(4);
  });

  it('normalizes bigint integer writes so dtBigInt can be used safely', () => {
    expect(resolveOneDbWriteMapping({ type: 'integer', value: 3000000000n }).rawValue).toBe(
      '3000000000',
    );
  });

  it('rejects invalid uri and integer values', () => {
    expect(() => resolveOneDbWriteMapping({ type: 'uri', value: 'relative/path' })).toThrow(
      BadRequestException,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'integer', value: 1.25 })).toThrow(
      BadRequestException,
    );
    expect(() =>
      resolveOneDbWriteMapping({ type: 'integer', value: 9223372036854775808n }),
    ).toThrow(BadRequestException);
    expect(() =>
      resolveOneDbWriteMapping({ type: 'numeric', value: '1234567890123456789' }),
    ).toThrow(BadRequestException);
    expect(() => resolveOneDbWriteMapping({ type: 'numeric', value: '12.34' })).toThrow(
      BadRequestException,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'double', value: 'NaN' })).toThrow(
      BadRequestException,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'float', value: Number.POSITIVE_INFINITY })).toThrow(
      BadRequestException,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'date', value: '2026-02-30' })).toThrow(
      BadRequestException,
    );
    expect(() =>
      resolveOneDbWriteMapping({ type: 'dateTime', value: '2026-04-15T13:45:00' }),
    ).toThrow(BadRequestException);
    expect(() => resolveOneDbWriteMapping({ type: 'hexBinary', value: 'ABC' })).toThrow(
      BadRequestException,
    );
  });

  it('returns undefined for unsupported storage ids at read time', () => {
    expect(getOneDbValueMappingByDataTypeId(5)).toBeUndefined();
    expect(getOneDbValueMappingByDataTypeId(999)).toBeUndefined();
  });
});
