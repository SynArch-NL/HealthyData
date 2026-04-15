export type OneDbDataTypeName =
  | 'dtTinyInt'
  | 'dtSmallInt'
  | 'dtInt'
  | 'dtBigInt'
  | 'dtNumeric'
  | 'dtFloat'
  | 'dtReal'
  | 'dtDate'
  | 'dtDateTime'
  | 'dtChar'
  | 'dtVarChar'
  | 'dtNChar'
  | 'dtNVarChar'
  | 'dtNVarCharMax'
  | 'dtBit'
  | 'dtBinary';

export type SupportedPrimitiveValue = boolean | number | string;
export type OneDbWriteValue = SupportedPrimitiveValue | Buffer;
export type StoredPrimitiveValue = SupportedPrimitiveValue | Date | Buffer;

export type ValueStorageInput =
  | { type: 'boolean'; value: boolean }
  | { type: 'integer'; value: number | bigint }
  | { type: 'numeric'; value: string | number | bigint }
  | { type: 'double'; value: string | number }
  | { type: 'float'; value: string | number }
  | { type: 'date'; value: string }
  | { type: 'dateTime'; value: string }
  | { type: 'hexBinary'; value: string }
  | { type: 'string'; value: string }
  | { type: 'uri'; value: string };

export interface OneDbValueMapping {
  dataTypeId: number;
  dataType: OneDbDataTypeName;
  tableName: OneDbDataTypeName;
}

export interface ValueReadResult {
  valueListId: string;
  dataTypeId: number;
  dataType: OneDbDataTypeName;
  rawValue: SupportedPrimitiveValue;
}

export function isBooleanValueInput(input: ValueStorageInput): input is { type: 'boolean'; value: boolean } {
  return input.type === 'boolean';
}

export function isIntegerValueInput(
  input: ValueStorageInput,
): input is { type: 'integer'; value: number | bigint } {
  return input.type === 'integer';
}

export function isNumericValueInput(
  input: ValueStorageInput,
): input is { type: 'numeric'; value: string | number | bigint } {
  return input.type === 'numeric';
}

export function isDoubleValueInput(
  input: ValueStorageInput,
): input is { type: 'double'; value: string | number } {
  return input.type === 'double';
}

export function isFloatValueInput(
  input: ValueStorageInput,
): input is { type: 'float'; value: string | number } {
  return input.type === 'float';
}

export function isDateValueInput(input: ValueStorageInput): input is { type: 'date'; value: string } {
  return input.type === 'date';
}

export function isDateTimeValueInput(input: ValueStorageInput): input is { type: 'dateTime'; value: string } {
  return input.type === 'dateTime';
}

export function isHexBinaryValueInput(
  input: ValueStorageInput,
): input is { type: 'hexBinary'; value: string } {
  return input.type === 'hexBinary';
}

export function isStringValueInput(input: ValueStorageInput): input is { type: 'string'; value: string } {
  return input.type === 'string';
}

export function isUriValueInput(input: ValueStorageInput): input is { type: 'uri'; value: string } {
  return input.type === 'uri';
}
