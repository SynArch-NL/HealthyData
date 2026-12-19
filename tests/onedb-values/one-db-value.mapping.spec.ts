import { BadRequestException } from '@nestjs/common';

import { InvalidValueError } from '../../src/domain/invalid-value.error';
import { describe, expect, it } from 'vitest';

import { parsePrimitiveValue } from '../../src/domain/lexical/xsd-lexical-parsers';
import {
  getOneDbValueMappingByDataTypeId,
  ONE_DB_VALUE_MAPPINGS,
  resolveOneDbWriteMapping,
} from '../../src/infrastructure/onedb-values/one-db-value.mapping';

describe('OneDB value mapping', () => {
  it('exposes the supported OneDB datatype ids used by the typed-value layer', () => {
    expect(ONE_DB_VALUE_MAPPINGS).toEqual([
      { dataTypeId: 1, dataType: 'dtShort', tableName: 'dtShort' },
      { dataTypeId: 2, dataType: 'dtInt', tableName: 'dtInt' },
      { dataTypeId: 3, dataType: 'dtLong', tableName: 'dtLong' },
      { dataTypeId: 4, dataType: 'dtDecimal', tableName: 'dtDecimal' },
      { dataTypeId: 5, dataType: 'dtInteger', tableName: 'dtInteger' },
      { dataTypeId: 6, dataType: 'dtFloat', tableName: 'dtFloat' },
      { dataTypeId: 7, dataType: 'dtDouble', tableName: 'dtDouble' },
      { dataTypeId: 8, dataType: 'dtDate', tableName: 'dtDate' },
      { dataTypeId: 9, dataType: 'dtTime', tableName: 'dtTime' },
      { dataTypeId: 10, dataType: 'dtDateTime', tableName: 'dtDateTime' },
      { dataTypeId: 11, dataType: 'dtString', tableName: 'dtString' },
      { dataTypeId: 12, dataType: 'dtBoolean', tableName: 'dtBoolean' },
      { dataTypeId: 13, dataType: 'dtBinary', tableName: 'dtBinary' },
      { dataTypeId: 14, dataType: 'dtIri', tableName: 'dtIri' },
      {
        dataTypeId: 15,
        dataType: 'dtTypedLiteral',
        tableName: 'dtTypedLiteral',
        qualifier: { column: 'datatypeId', lookupTable: 'literalDatatypes', field: 'datatype' },
      },
      {
        dataTypeId: 16,
        dataType: 'dtLangString',
        tableName: 'dtLangString',
        qualifier: { column: 'languageTagId', lookupTable: 'languageTags', field: 'language' },
      },
    ]);
  });

  it('maps language-tagged literals to dtLangString with their tag in lower case', () => {
    expect(
      resolveOneDbWriteMapping({ type: 'langString', value: 'Hallo', language: 'NL-be' }),
    ).toMatchObject({
      mapping: {
        dataTypeId: 16,
        dataType: 'dtLangString',
        qualifier: { column: 'languageTagId', lookupTable: 'languageTags', field: 'language' },
      },
      rawValue: 'Hallo',
      qualifier: 'nl-be',
    });
    expect(() =>
      resolveOneDbWriteMapping({ type: 'langString', value: 'Hallo', language: 'nl_NL' }),
    ).toThrow(BadRequestException);
  });

  it('maps strings to dtString, uris to dtIri and typed literals to dtTypedLiteral with their datatype', () => {
    expect(resolveOneDbWriteMapping({ type: 'string', value: 'abc' }).mapping.dataTypeId).toBe(11);
    expect(
      resolveOneDbWriteMapping({ type: 'string', value: 'übernachtß' }).mapping.dataTypeId,
    ).toBe(11);
    // A string that looks like an IRI is a string: the table, not the value, decides the term kind.
    expect(
      resolveOneDbWriteMapping({ type: 'string', value: 'https://example.org/patient/123' }).mapping
        .dataTypeId,
    ).toBe(11);
    expect(
      resolveOneDbWriteMapping({ type: 'uri', value: 'https://example.org/patient/123' }).mapping
        .dataTypeId,
    ).toBe(14);
    expect(
      resolveOneDbWriteMapping({
        type: 'typedLiteral',
        value: 'https://example.org/x',
        datatype: 'http://www.w3.org/2001/XMLSchema#anyURI',
      }),
    ).toEqual({
      mapping: {
        dataTypeId: 15,
        dataType: 'dtTypedLiteral',
        tableName: 'dtTypedLiteral',
        qualifier: { column: 'datatypeId', lookupTable: 'literalDatatypes', field: 'datatype' },
      },
      rawValue: 'https://example.org/x',
      qualifier: 'http://www.w3.org/2001/XMLSchema#anyURI',
    });
    expect(() =>
      resolveOneDbWriteMapping({ type: 'typedLiteral', value: 'x', datatype: 'not-an-iri' }),
    ).toThrow(InvalidValueError);
    expect(
      resolveOneDbWriteMapping({ type: 'uri', value: '  https://example.org/patient/trimmed  ' })
        .rawValue,
    ).toBe('https://example.org/patient/trimmed');
  });

  it('maps booleans to dtBoolean', () => {
    expect(resolveOneDbWriteMapping({ type: 'boolean', value: true }).mapping.dataTypeId).toBe(12);
  });

  it('maps explicit short, int, long and integer inputs to their XSD-aligned tables', () => {
    expect(resolveOneDbWriteMapping({ type: 'short', value: '42' })).toMatchObject({
      mapping: { dataTypeId: 1, tableName: 'dtShort' },
      rawValue: 42,
    });
    expect(resolveOneDbWriteMapping({ type: 'int', value: 2026 })).toMatchObject({
      mapping: { dataTypeId: 2, tableName: 'dtInt' },
      rawValue: 2026,
    });
    expect(resolveOneDbWriteMapping({ type: 'long', value: '3000000000' })).toMatchObject({
      mapping: { dataTypeId: 3, tableName: 'dtLong' },
      rawValue: '3000000000',
    });
    expect(
      resolveOneDbWriteMapping({ type: 'integer', value: '9223372036854775808' }),
    ).toMatchObject({
      mapping: { dataTypeId: 5, tableName: 'dtInteger' },
      rawValue: '9223372036854775808',
    });
  });

  it('maps explicit decimal and numeric inputs to dtDecimal', () => {
    expect(resolveOneDbWriteMapping({ type: 'decimal', value: '67890.500' })).toMatchObject({
      mapping: { dataTypeId: 4, tableName: 'dtDecimal' },
      rawValue: '67890.5',
    });
    expect(resolveOneDbWriteMapping({ type: 'numeric', value: 12.5 })).toMatchObject({
      mapping: { dataTypeId: 4, tableName: 'dtDecimal' },
      rawValue: '12.5',
    });
  });

  // PostgreSQL's numeric holds at most 131,072 digits before the decimal point and 16,383 after it (#178).
  it('refuses a decimal or integer beyond the limits of PostgreSQL numeric, counted on the canonical value', () => {
    const decimal = (value: string) => () => resolveOneDbWriteMapping({ type: 'decimal', value });
    const integer = (value: string) => () => resolveOneDbWriteMapping({ type: 'integer', value });
    const decimalLimit =
      'xsd:decimal values must have at most 131072 digits before the decimal point and 16383 after it';
    const integerLimit = 'xsd:integer values must have at most 131072 digits';

    expect(decimal(`-${'9'.repeat(131_072)}.${'9'.repeat(16_383)}`)).not.toThrow();
    expect(decimal(`0.${'9'.repeat(16_384)}`)).toThrow(decimalLimit);
    expect(decimal('9'.repeat(131_073))).toThrow(decimalLimit);
    expect(() =>
      resolveOneDbWriteMapping({ type: 'numeric', value: `0.${'9'.repeat(16_384)}` }),
    ).toThrow(decimalLimit);
    // Leading and trailing zeros are not stored, so they do not count.
    expect(
      decimal(`${'0'.repeat(10)}${'9'.repeat(131_072)}.${'9'.repeat(16_383)}${'0'.repeat(10)}`),
    ).not.toThrow();

    expect(integer('9'.repeat(131_072))).not.toThrow();
    expect(integer(`-${'9'.repeat(131_072)}`)).not.toThrow();
    expect(integer(`${'0'.repeat(10)}${'9'.repeat(131_072)}`)).not.toThrow();
    expect(integer('9'.repeat(131_073))).toThrow(integerLimit);
  });

  // Stripping the trailing zeros with a regex took quadratic time on many zeros that a non-zero digit
  // ends, and BigInt took seconds on a body-sized integer; both ran before the limit was checked (#178).
  it('refuses a decimal with very many fraction zeros and a very long integer in linear time', () => {
    let started = performance.now();
    expect(() =>
      resolveOneDbWriteMapping({ type: 'decimal', value: `0.${'0'.repeat(200_000)}1` }),
    ).toThrow('xsd:decimal values must have at most');
    expect(performance.now() - started).toBeLessThan(1000);
    // BigInt takes about half a second for four million digits; counting them takes a few milliseconds.
    started = performance.now();
    expect(() =>
      resolveOneDbWriteMapping({ type: 'integer', value: '9'.repeat(4_000_000) }),
    ).toThrow('xsd:integer values must have at most');
    expect(() =>
      parsePrimitiveValue('integer', '9'.repeat(4_000_000), 'object.value', 'body'),
    ).toThrow('xsd:integer values must have at most');
    expect(() =>
      parsePrimitiveValue('long', '9'.repeat(4_000_000), 'object.value', 'body'),
    ).toThrow('object.value must fit the xsd:long lexical range');
    expect(performance.now() - started).toBeLessThan(200);
    // Trailing zeros alone are still stripped, also many of them.
    expect(
      resolveOneDbWriteMapping({ type: 'decimal', value: `1.5${'0'.repeat(200_000)}` }).rawValue,
    ).toBe('1.5');
  });

  it('maps explicit double and float inputs to the active floating-point dt tables', () => {
    expect(resolveOneDbWriteMapping({ type: 'double', value: '12.5' }).mapping.dataTypeId).toBe(7);
    expect(resolveOneDbWriteMapping({ type: 'double', value: '12.5' }).rawValue).toBe(12.5);
    expect(resolveOneDbWriteMapping({ type: 'float', value: '12.5' }).mapping.dataTypeId).toBe(6);
    expect(resolveOneDbWriteMapping({ type: 'float', value: '12.5' }).rawValue).toBe(
      Math.fround(12.5),
    );
  });

  it('maps explicit date, time and dateTime inputs to their dt tables', () => {
    expect(resolveOneDbWriteMapping({ type: 'date', value: '2026-04-15' })).toMatchObject({
      mapping: { dataTypeId: 8, tableName: 'dtDate' },
      rawValue: '2026-04-15',
    });
    expect(resolveOneDbWriteMapping({ type: 'time', value: '13:45:00.123' })).toMatchObject({
      mapping: { dataTypeId: 9, tableName: 'dtTime' },
      rawValue: '13:45:00.123',
    });
    expect(
      resolveOneDbWriteMapping({
        type: 'dateTime',
        value: '2026-04-15T15:45:00+02:00',
      }),
    ).toMatchObject({
      mapping: { dataTypeId: 10, tableName: 'dtDateTime' },
      rawValue: '2026-04-15 13:45:00.000',
    });
  });

  it('maps explicit hexBinary inputs to dtBinary', () => {
    const resolved = resolveOneDbWriteMapping({ type: 'hexBinary', value: '0a0B' });

    expect(resolved.mapping.dataTypeId).toBe(13);
    expect(Buffer.isBuffer(resolved.rawValue)).toBe(true);
    expect((resolved.rawValue as Buffer).toString('hex')).toBe('0a0b');
  });

  it('rejects invalid uri and numeric values', () => {
    expect(() => resolveOneDbWriteMapping({ type: 'uri', value: 'relative/path' })).toThrow(
      InvalidValueError,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'short', value: 40000 })).toThrow(
      BadRequestException,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'int', value: '999999999999' })).toThrow(
      BadRequestException,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'long', value: '9223372036854775808' })).toThrow(
      BadRequestException,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'decimal', value: '12.3.4' })).toThrow(
      BadRequestException,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'double', value: 'NaN' })).toThrow(
      BadRequestException,
    );
    expect(() =>
      resolveOneDbWriteMapping({ type: 'float', value: Number.POSITIVE_INFINITY }),
    ).toThrow(BadRequestException);
    expect(() => resolveOneDbWriteMapping({ type: 'date', value: '2026-02-30' })).toThrow(
      BadRequestException,
    );
    expect(() => resolveOneDbWriteMapping({ type: 'time', value: '25:00:00' })).toThrow(
      BadRequestException,
    );
    expect(() =>
      resolveOneDbWriteMapping({ type: 'dateTime', value: '2026-04-15T13:45:00' }),
    ).toThrow(InvalidValueError);
    expect(() => resolveOneDbWriteMapping({ type: 'hexBinary', value: 'ABC' })).toThrow(
      BadRequestException,
    );
  });

  // A float is stored as a 32-bit value: a double beyond its range rounds to infinity, which HD does not store (#182).
  it('refuses a float whose 32-bit value is not finite, and keeps the largest float', () => {
    for (const value of ['1e39', '-1e39', '3.5e38', 1e39]) {
      expect(() => resolveOneDbWriteMapping({ type: 'float', value })).toThrow(
        'xsd:float values must be finite numeric literals',
      );
    }
    expect(resolveOneDbWriteMapping({ type: 'float', value: '3.4028235e38' }).rawValue).toBe(
      Math.fround(3.4028235e38),
    );
    expect(resolveOneDbWriteMapping({ type: 'double', value: '1e39' }).rawValue).toBe(1e39);
  });

  it('returns undefined for unsupported storage ids at read time', () => {
    expect(getOneDbValueMappingByDataTypeId(17)).toBeUndefined();
    expect(getOneDbValueMappingByDataTypeId(999)).toBeUndefined();
  });

  it.each([
    ['13:45:00.10', '13:45:00.1'],
    ['13:45:00.100000', '13:45:00.1'],
    ['13:45:00.000', '13:45:00'],
    ['13:45:00', '13:45:00'],
    ['13:45:00.120300', '13:45:00.1203'],
  ])(
    'writes the time %s in its canonical form %s, as PostgreSQL does (#122)',
    (value, canonical) => {
      expect(resolveOneDbWriteMapping({ type: 'time', value })).toMatchObject({
        rawValue: canonical,
      });
    },
  );
});
