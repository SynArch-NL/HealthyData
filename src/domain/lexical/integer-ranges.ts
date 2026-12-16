/**
 * The ranges of the bounded XSD integer types, which are also those of PostgreSQL's `smallint`,
 * `integer` and `bigint`, the columns that store them. The API's parsers and the storage mapping both
 * check them.
 */
export const SHORT_MIN = -32768n;
export const SHORT_MAX = 32767n;
export const INT_MIN = -2147483648n;
export const INT_MAX = 2147483647n;
export const LONG_MIN = -9223372036854775808n;
export const LONG_MAX = 9223372036854775807n;
