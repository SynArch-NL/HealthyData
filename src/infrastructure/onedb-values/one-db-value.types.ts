export type OneDbDataTypeName = 'dtInt' | 'dtVarChar' | 'dtNVarCharMax' | 'dtBit';

export type SupportedPrimitiveValue = boolean | number | string;

export type ValueStorageInput =
  | { type: 'boolean'; value: boolean }
  | { type: 'integer'; value: number }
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

export function isIntegerValueInput(input: ValueStorageInput): input is { type: 'integer'; value: number } {
  return input.type === 'integer';
}

export function isStringValueInput(input: ValueStorageInput): input is { type: 'string'; value: string } {
  return input.type === 'string';
}

export function isUriValueInput(input: ValueStorageInput): input is { type: 'uri'; value: string } {
  return input.type === 'uri';
}
