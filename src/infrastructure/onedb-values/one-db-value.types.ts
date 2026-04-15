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
  | 'dtBinary';

export type SupportedPrimitiveValue = boolean | number | string;
export type OneDbWriteValue = SupportedPrimitiveValue | Buffer;
export type StoredPrimitiveValue = SupportedPrimitiveValue | Date | Buffer;

export type ValueStorageInput =
  | { type: 'boolean'; value: boolean }
  | { type: 'short'; value: string | number | bigint }
  | { type: 'int'; value: string | number | bigint }
  | { type: 'long'; value: string | number | bigint }
  | { type: 'integer'; value: string | number | bigint }
  | { type: 'decimal'; value: string | number | bigint }
  | { type: 'numeric'; value: string | number | bigint }
  | { type: 'double'; value: string | number }
  | { type: 'float'; value: string | number }
  | { type: 'date'; value: string }
  | { type: 'time'; value: string }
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

export function isShortValueInput(
  input: ValueStorageInput,
): input is { type: 'short'; value: string | number | bigint } {
  return input.type === 'short';
}

export function isIntValueInput(
  input: ValueStorageInput,
): input is { type: 'int'; value: string | number | bigint } {
  return input.type === 'int';
}

export function isLongValueInput(
  input: ValueStorageInput,
): input is { type: 'long'; value: string | number | bigint } {
  return input.type === 'long';
}

export function isIntegerValueInput(
  input: ValueStorageInput,
): input is { type: 'integer'; value: string | number | bigint } {
  return input.type === 'integer';
}

export function isDecimalValueInput(
  input: ValueStorageInput,
): input is { type: 'decimal'; value: string | number | bigint } {
  return input.type === 'decimal';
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

export function isTimeValueInput(input: ValueStorageInput): input is { type: 'time'; value: string } {
  return input.type === 'time';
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
