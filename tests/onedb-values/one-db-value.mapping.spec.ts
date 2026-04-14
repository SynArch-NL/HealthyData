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
      { dataTypeId: 3, dataType: 'dtInt', tableName: 'dtInt' },
      { dataTypeId: 13, dataType: 'dtVarChar', tableName: 'dtVarChar' },
      { dataTypeId: 16, dataType: 'dtNVarCharMax', tableName: 'dtNVarCharMax' },
      { dataTypeId: 17, dataType: 'dtBit', tableName: 'dtBit' },
    ]);
  });

  it('maps short strings and URIs to dtVarChar', () => {
    expect(resolveOneDbWriteMapping({ type: 'string', value: 'abc' }).mapping.dataTypeId).toBe(13);
    expect(
      resolveOneDbWriteMapping({ type: 'uri', value: 'https://example.org/patient/123' }).mapping
        .dataTypeId,
    ).toBe(13);
  });

  it('maps long strings to dtNVarCharMax', () => {
    const longText = 'x'.repeat(257);

    expect(resolveOneDbWriteMapping({ type: 'string', value: longText }).mapping.dataTypeId).toBe(16);
  });

  it('maps booleans and integers to dtBit and dtInt', () => {
    expect(resolveOneDbWriteMapping({ type: 'boolean', value: true }).mapping.dataTypeId).toBe(17);
    expect(resolveOneDbWriteMapping({ type: 'integer', value: 42 }).mapping.dataTypeId).toBe(3);
  });

  it('rejects invalid uri and integer values', () => {
    expect(() => resolveOneDbWriteMapping({ type: 'uri', value: 'relative/path' })).toThrow(
      BadRequestException,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'integer', value: 1.25 })).toThrow(
      BadRequestException,
    );
  });

  it('returns undefined for unsupported storage ids at read time', () => {
    expect(getOneDbValueMappingByDataTypeId(999)).toBeUndefined();
  });
});
