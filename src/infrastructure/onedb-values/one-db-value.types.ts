export type OneDbDataTypeName =
  | 'dtShort'
  | 'dtInt'
  | 'dtLong'
  | 'dtDecimal'
  | 'dtInteger'
  | 'dtFloat'
  | 'dtDouble'
  | 'dtDate'
  | 'dtTime'
  | 'dtDateTime'
  | 'dtString'
  | 'dtBoolean'
  | 'dtBinary'
  | 'dtIri'
  | 'dtTypedLiteral'
  | 'dtLangString';

export type SupportedPrimitiveValue = boolean | number | string;
export type OneDbWriteValue = SupportedPrimitiveValue | Buffer;
export type StoredPrimitiveValue = SupportedPrimitiveValue | Date | Buffer;

/**
 * A value to store or look up, as the parse of its datatype gave it (`parseLiteralValue` in
 * `src/domain/datatypes/literal-datatypes.ts`, `IRI_TERMS.parse` for an IRI): in its canonical
 * form, and checked. The storage mapping trusts it and writes it as it is (#140), so nothing may
 * build one from input that did not go through that parse.
 */
export type ValueStorageInput =
  | { type: 'boolean'; value: boolean }
  | { type: 'short'; value: number }
  | { type: 'int'; value: number }
  /** A number where JavaScript holds it exactly, otherwise its canonical digits. */
  | { type: 'long'; value: number | string }
  | { type: 'integer'; value: number | string }
  | { type: 'decimal'; value: string }
  | { type: 'numeric'; value: string }
  | { type: 'double'; value: number }
  | { type: 'float'; value: number }
  | { type: 'date'; value: string }
  | { type: 'time'; value: string }
  /** The canonical `xsd:dateTime`, in UTC: `YYYY-MM-DDThh:mm:ss.fffZ`. */
  | { type: 'dateTime'; value: string }
  /** Upper-case hexadecimal digits. */
  | { type: 'hexBinary'; value: string }
  | { type: 'string'; value: string }
  | { type: 'uri'; value: string }
  /** A literal of a datatype without a value table of its own; `datatype` is its absolute IRI. */
  | { type: 'typedLiteral'; value: string; datatype: string }
  /**
   * A language-tagged literal (rdf:langString); `language` is its well-formed BCP 47 tag in lower
   * case.
   */
  | { type: 'langString'; value: string; language: string };

/**
 * A column of a typed value table that refers to a lookup table and qualifies the value, such as
 * the datatype of a typed literal. The value is unique within its qualifier, and reads return the
 * qualifier under `field`.
 */
export interface OneDbValueQualifier {
  column: string;
  lookupTable: string;
  field: 'datatype' | 'language';
}

export interface OneDbValueMapping {
  dataTypeId: number;
  dataType: OneDbDataTypeName;
  tableName: OneDbDataTypeName;
  qualifier?: OneDbValueQualifier;
}

export interface ValueReadResult {
  valueListId: string;
  dataTypeId: number;
  dataType: OneDbDataTypeName;
  rawValue: SupportedPrimitiveValue;
  /** The datatype IRI of a `dtTypedLiteral` value. */
  datatype?: string;
  /** The language tag of a `dtLangString` value, in lower case. */
  language?: string;
}

export function isBooleanValueInput(
  input: ValueStorageInput,
): input is { type: 'boolean'; value: boolean } {
  return input.type === 'boolean';
}

export function isShortValueInput(
  input: ValueStorageInput,
): input is { type: 'short'; value: number } {
  return input.type === 'short';
}

export function isIntValueInput(input: ValueStorageInput): input is { type: 'int'; value: number } {
  return input.type === 'int';
}

export function isLongValueInput(
  input: ValueStorageInput,
): input is { type: 'long'; value: number | string } {
  return input.type === 'long';
}

export function isIntegerValueInput(
  input: ValueStorageInput,
): input is { type: 'integer'; value: number | string } {
  return input.type === 'integer';
}

export function isDecimalValueInput(
  input: ValueStorageInput,
): input is { type: 'decimal'; value: string } {
  return input.type === 'decimal';
}

export function isNumericValueInput(
  input: ValueStorageInput,
): input is { type: 'numeric'; value: string } {
  return input.type === 'numeric';
}

export function isDoubleValueInput(
  input: ValueStorageInput,
): input is { type: 'double'; value: number } {
  return input.type === 'double';
}

export function isFloatValueInput(
  input: ValueStorageInput,
): input is { type: 'float'; value: number } {
  return input.type === 'float';
}

export function isDateValueInput(
  input: ValueStorageInput,
): input is { type: 'date'; value: string } {
  return input.type === 'date';
}

export function isTimeValueInput(
  input: ValueStorageInput,
): input is { type: 'time'; value: string } {
  return input.type === 'time';
}

export function isDateTimeValueInput(
  input: ValueStorageInput,
): input is { type: 'dateTime'; value: string } {
  return input.type === 'dateTime';
}

export function isHexBinaryValueInput(
  input: ValueStorageInput,
): input is { type: 'hexBinary'; value: string } {
  return input.type === 'hexBinary';
}

export function isStringValueInput(
  input: ValueStorageInput,
): input is { type: 'string'; value: string } {
  return input.type === 'string';
}

export function isUriValueInput(input: ValueStorageInput): input is { type: 'uri'; value: string } {
  return input.type === 'uri';
}

export function isLangStringValueInput(
  input: ValueStorageInput,
): input is { type: 'langString'; value: string; language: string } {
  return input.type === 'langString';
}

export function isTypedLiteralValueInput(
  input: ValueStorageInput,
): input is { type: 'typedLiteral'; value: string; datatype: string } {
  return input.type === 'typedLiteral';
}
