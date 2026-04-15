export type OneDbDataTypeName =
  | 'dtTinyInt'
  | 'dtSmallInt'
  | 'dtInt'
  | 'dtBigInt'
  | 'dtNumeric'
  | 'dtDateTime'
  | 'dtChar'
  | 'dtVarChar'
  | 'dtNChar'
  | 'dtNVarChar'
  | 'dtNVarCharMax'
  | 'dtBit';

export type SupportedPrimitiveValue = boolean | number | string;
export type StoredPrimitiveValue = SupportedPrimitiveValue | Date;

export type ValueStorageInput =
  | { type: 'boolean'; value: boolean }
  | { type: 'integer'; value: number | bigint }
  | { type: 'numeric'; value: string | number | bigint }
  | { type: 'dateTime'; value: string }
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

export function isDateTimeValueInput(input: ValueStorageInput): input is { type: 'dateTime'; value: string } {
  return input.type === 'dateTime';
}

export function isStringValueInput(input: ValueStorageInput): input is { type: 'string'; value: string } {
  return input.type === 'string';
}

export function isUriValueInput(input: ValueStorageInput): input is { type: 'uri'; value: string } {
  return input.type === 'uri';
}
