import type { TransformFnParams } from 'class-transformer';

/**
 * A boolean from its text in a query: `true` or `false`, in any case and with spaces around it; a
 * boolean passes unchanged. Any other value stays as sent, so that `@IsBoolean()` refuses it.
 */
export function booleanFromQueryText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' ? true : normalized === 'false' ? false : value;
}

/** `booleanFromQueryText` as a DTO transform: `includeMetadata` of the `GET /triples` routes. */
export function queryBoolean({ value }: TransformFnParams): unknown {
  return booleanFromQueryText(value);
}
