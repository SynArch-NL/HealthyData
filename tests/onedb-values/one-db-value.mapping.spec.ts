import { describe, expect, it } from 'vitest';

import {
  LITERAL_DATATYPES,
  parseLiteralValue,
  TYPED_LITERAL_DATATYPES,
} from '../../src/domain/datatypes/literal-datatypes';
import type { ValueStorageInput } from '../../src/infrastructure/onedb-values/one-db-value.types';
import {
  getOneDbValueMappingByDataTypeId,
  ONE_DB_VALUE_MAPPINGS,
  resolveOneDbWriteMapping,
} from '../../src/infrastructure/onedb-values/one-db-value.mapping';

/** A lexical form of each literal datatype of the registry. */
const SAMPLES: Record<string, string> = {
  'xsd:string': 'text',
  'xsd:boolean': '1',
  'xsd:short': '7',
  'xsd:int': '7',
  'xsd:long': '7',
  'xsd:integer': '7',
  'xsd:decimal': '1.50',
  'xsd:double': '1.5',
  'xsd:float': '1.5',
  'xsd:date': '2026-04-15',
  'xsd:time': '13:45:00.10',
  'xsd:dateTime': '2026-04-15T15:45:00+02:00',
  'xsd:hexBinary': '0a',
  'xsd:anyURI': '../a',
};

/**
 * The table of each row of the registry. The storage mapping decides it, not the registry: storage
 * stays out of `src/domain` (#140, #143).
 */
const TABLES: Record<string, string> = {
  'xsd:string': 'dtString',
  'xsd:boolean': 'dtBoolean',
  'xsd:short': 'dtShort',
  'xsd:int': 'dtInt',
  'xsd:long': 'dtLong',
  'xsd:integer': 'dtInteger',
  'xsd:decimal': 'dtDecimal',
  'xsd:double': 'dtDouble',
  'xsd:float': 'dtFloat',
  'xsd:date': 'dtDate',
  'xsd:time': 'dtTime',
  'xsd:dateTime': 'dtDateTime',
  'xsd:hexBinary': 'dtBinary',
  'xsd:anyURI': 'dtTypedLiteral',
};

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

  it('maps language-tagged literals to dtLangString with their tag, which the parse gave in lower case', () => {
    expect(
      resolveOneDbWriteMapping({ type: 'langString', value: 'Hallo', language: 'nl-be' }),
    ).toMatchObject({
      mapping: {
        dataTypeId: 16,
        dataType: 'dtLangString',
        qualifier: { column: 'languageTagId', lookupTable: 'languageTags', field: 'language' },
      },
      rawValue: 'Hallo',
      qualifier: 'nl-be',
    });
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
  });

  it('maps booleans to dtBoolean', () => {
    expect(resolveOneDbWriteMapping({ type: 'boolean', value: true }).mapping.dataTypeId).toBe(12);
  });

  it('maps explicit short, int, long and integer inputs to their XSD-aligned tables', () => {
    expect(resolveOneDbWriteMapping({ type: 'short', value: 42 })).toMatchObject({
      mapping: { dataTypeId: 1, tableName: 'dtShort' },
      rawValue: 42,
    });
    expect(resolveOneDbWriteMapping({ type: 'int', value: 2026 })).toMatchObject({
      mapping: { dataTypeId: 2, tableName: 'dtInt' },
      rawValue: 2026,
    });
    expect(resolveOneDbWriteMapping({ type: 'long', value: 3000000000 })).toMatchObject({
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
    expect(resolveOneDbWriteMapping({ type: 'decimal', value: '67890.5' })).toMatchObject({
      mapping: { dataTypeId: 4, tableName: 'dtDecimal' },
      rawValue: '67890.5',
    });
    expect(resolveOneDbWriteMapping({ type: 'numeric', value: '12.5' })).toMatchObject({
      mapping: { dataTypeId: 4, tableName: 'dtDecimal' },
      rawValue: '12.5',
    });
  });

  it('maps explicit double and float inputs to the active floating-point dt tables', () => {
    expect(resolveOneDbWriteMapping({ type: 'double', value: 12.5 }).mapping.dataTypeId).toBe(7);
    expect(resolveOneDbWriteMapping({ type: 'double', value: 12.5 }).rawValue).toBe(12.5);
    expect(resolveOneDbWriteMapping({ type: 'float', value: 12.5 }).mapping.dataTypeId).toBe(6);
    // The 32-bit value that PostgreSQL's real stores.
    expect(resolveOneDbWriteMapping({ type: 'float', value: 0.1 }).rawValue).toBe(Math.fround(0.1));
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
    // The parse gives the instant in UTC; a timestamp without time zone holds it.
    expect(
      resolveOneDbWriteMapping({ type: 'dateTime', value: '2026-04-15T13:45:00.123Z' }),
    ).toMatchObject({
      mapping: { dataTypeId: 10, tableName: 'dtDateTime' },
      rawValue: '2026-04-15 13:45:00.123',
    });
  });

  it('maps explicit hexBinary inputs to dtBinary', () => {
    const resolved = resolveOneDbWriteMapping({ type: 'hexBinary', value: '0A0B' });

    expect(resolved.mapping.dataTypeId).toBe(13);
    expect(Buffer.isBuffer(resolved.rawValue)).toBe(true);
    expect((resolved.rawValue as Buffer).toString('hex')).toBe('0a0b');
  });

  // #140: the parse of the datatype checks a value once; the mapping writes what it gives.
  it('maps every row of the registry, by each name of its type, to its table of the mapping', () => {
    const rows = [...LITERAL_DATATYPES, ...TYPED_LITERAL_DATATYPES];
    expect(Object.keys(TABLES)).toEqual(rows.map((datatype) => datatype.prefixed));
    for (const datatype of rows) {
      const value = parseLiteralValue(datatype, SAMPLES[datatype.prefixed]!, 'object');
      for (const type of new Set([datatype.storedAs, ...datatype.legacyNames])) {
        const { mapping } = resolveOneDbWriteMapping({
          type,
          value,
          ...(type === 'typedLiteral' ? { datatype: datatype.iri } : {}),
        } as ValueStorageInput);
        expect(ONE_DB_VALUE_MAPPINGS, `${datatype.prefixed} as ${type}`).toContain(mapping);
        expect(mapping.tableName, `${datatype.prefixed} as ${type}`).toBe(
          TABLES[datatype.prefixed],
        );
      }
    }
    // With IRIs and language-tagged literals beside the rows, every table of the mapping is used.
    const iri = resolveOneDbWriteMapping({ type: 'uri', value: 'urn:x' }).mapping.tableName;
    const langString = resolveOneDbWriteMapping({ type: 'langString', value: 'a', language: 'en' })
      .mapping.tableName;
    expect(new Set([...Object.values(TABLES), iri, langString])).toEqual(
      new Set(ONE_DB_VALUE_MAPPINGS.map((mapping) => mapping.tableName)),
    );
  });

  it('returns undefined for unsupported storage ids at read time', () => {
    expect(getOneDbValueMappingByDataTypeId(17)).toBeUndefined();
    expect(getOneDbValueMappingByDataTypeId(999)).toBeUndefined();
  });
});
