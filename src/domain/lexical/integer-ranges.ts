/**
 * The ranges of the bounded XSD integer types, which are also those of PostgreSQL's `smallint`,
 * `integer` and `bigint`, the columns that store them. The parses of the datatype registry check
 * them (`datatypes/literal-datatypes.ts`); the storage mapping trusts what they give (#140).
 */
export const SHORT_MIN = -32768n;
export const SHORT_MAX = 32767n;
export const INT_MIN = -2147483648n;
export const INT_MAX = 2147483647n;
export const LONG_MIN = -9223372036854775808n;
export const LONG_MAX = 9223372036854775807n;

/**
 * The digits that PostgreSQL's unconstrained `numeric` holds before the decimal point and after it.
 * The canonical value is checked, so leading and trailing zeros do not count; a value beyond the
 * limits would fail in PostgreSQL (SQLSTATE 22003), after a dry run had accepted it (#178).
 */
export const NUMERIC_MAX_INTEGER_DIGITS = 131072;
export const NUMERIC_MAX_FRACTION_DIGITS = 16383;

/**
 * The digits of a whole-number token without its sign and leading zeros. Counted before `BigInt`,
 * whose parse of a token of the body's size takes seconds, so a value beyond the limit costs no
 * more than its length (#178).
 */
export function integerDigitCount(token: string): number {
  let start = token.startsWith('+') || token.startsWith('-') ? 1 : 0;
  while (start < token.length - 1 && token.charCodeAt(start) === 48) start++;
  return token.length - start;
}
