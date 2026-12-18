import type { TransformFnParams } from 'class-transformer';

/**
 * An integer from its decimal digits, leading zeros allowed; a JSON integer passes unchanged.
 * `Number()`, which `@Type(() => Number)` calls, also takes `0x10`, `1e3`, `" 5 "`, `+5`, `true`
 * and fractions, and an empty value as 0 (#187); any value that is not decimal digits stays as
 * sent, so that `@IsInt()` refuses it.
 */
export function integerFromDecimalDigits(value: unknown): unknown {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
}

/**
 * `integerFromDecimalDigits` as a DTO transform: the limit and offset of GET /triples, the limit of
 * the subject search (#193) and the counts of a legacy JSON shape (#200).
 */
export function decimalDigits({ value }: TransformFnParams): unknown {
  return integerFromDecimalDigits(value);
}
