import {
  isBooleanValueInput,
  isDateTimeValueInput,
  isDateValueInput,
  isDecimalValueInput,
  isDoubleValueInput,
  isFloatValueInput,
  isHexBinaryValueInput,
  isIntegerValueInput,
  isIntValueInput,
  isLangStringValueInput,
  isLongValueInput,
  isNumericValueInput,
  isShortValueInput,
  isStringValueInput,
  isTimeValueInput,
  isTypedLiteralValueInput,
  isUriValueInput,
  type OneDbValueMapping,
  type OneDbWriteValue,
  type ValueStorageInput,
} from './one-db-value.types';

export const ONE_DB_VALUE_MAPPINGS = Object.freeze([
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
  // One table per RDF term kind (ADR 0002): IRIs apart from strings, and literals of a datatype
  // without a table of its own with their datatype IRI from literalDatatypes.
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
] satisfies readonly OneDbValueMapping[]);

const mappingsById = new Map(ONE_DB_VALUE_MAPPINGS.map((mapping) => [mapping.dataTypeId, mapping]));

export interface ResolvedValueWrite {
  mapping: OneDbValueMapping;
  rawValue: OneDbWriteValue;
  /** The value of the mapping's qualifier column, such as the datatype IRI of a typed literal. */
  qualifier?: string;
}

export function getOneDbValueMappingByDataTypeId(
  dataTypeId: number,
): OneDbValueMapping | undefined {
  return mappingsById.get(dataTypeId);
}

/**
 * The table of a value and what its column gets. The value is what the parse of its datatype gave
 * (`ValueStorageInput`), so the mapping checks nothing again (#140): it only converts a value whose
 * column takes another form.
 */
export function resolveOneDbWriteMapping(input: ValueStorageInput): ResolvedValueWrite {
  if (isBooleanValueInput(input)) {
    return { mapping: requireMapping(12), rawValue: input.value };
  }

  if (isShortValueInput(input)) {
    return { mapping: requireMapping(1), rawValue: input.value };
  }

  if (isIntValueInput(input)) {
    return { mapping: requireMapping(2), rawValue: input.value };
  }

  if (isLongValueInput(input)) {
    return { mapping: requireMapping(3), rawValue: String(input.value) };
  }

  if (isIntegerValueInput(input)) {
    return { mapping: requireMapping(5), rawValue: String(input.value) };
  }

  if (isDecimalValueInput(input) || isNumericValueInput(input)) {
    return { mapping: requireMapping(4), rawValue: input.value };
  }

  if (isDoubleValueInput(input)) {
    return { mapping: requireMapping(7), rawValue: input.value };
  }

  if (isFloatValueInput(input)) {
    // The 32-bit value that PostgreSQL's real stores; the parse refused one that is not finite.
    return { mapping: requireMapping(6), rawValue: Math.fround(input.value) };
  }

  if (isDateValueInput(input)) {
    return { mapping: requireMapping(8), rawValue: input.value };
  }

  if (isTimeValueInput(input)) {
    return { mapping: requireMapping(9), rawValue: input.value };
  }

  if (isDateTimeValueInput(input)) {
    // A `timestamp without time zone` holds the instant in UTC.
    return {
      mapping: requireMapping(10),
      rawValue: input.value.replace('T', ' ').replace(/Z$/, ''),
    };
  }

  if (isHexBinaryValueInput(input)) {
    return { mapping: requireMapping(13), rawValue: Buffer.from(input.value, 'hex') };
  }

  if (isUriValueInput(input)) {
    return { mapping: requireMapping(14), rawValue: input.value };
  }

  if (isTypedLiteralValueInput(input)) {
    return { mapping: requireMapping(15), rawValue: input.value, qualifier: input.datatype };
  }

  if (isLangStringValueInput(input)) {
    return { mapping: requireMapping(16), rawValue: input.value, qualifier: input.language };
  }

  if (isStringValueInput(input)) {
    return { mapping: requireMapping(11), rawValue: input.value };
  }

  throw new Error('Unsupported value input');
}

function requireMapping(dataTypeId: number): OneDbValueMapping {
  const mapping = getOneDbValueMappingByDataTypeId(dataTypeId);

  if (!mapping) {
    throw new Error(`Missing OneDB mapping for dataTypeId ${dataTypeId}`);
  }

  return mapping;
}
