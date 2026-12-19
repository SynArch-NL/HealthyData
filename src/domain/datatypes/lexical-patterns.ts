/** `xsd:decimal`: digits with an optional fraction, `1.` and `.5` included, and no exponent. */
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * The lexical forms of the literal datatypes that HD stores in a table of their own, each declared
 * once (#140): the parses of `literal-datatypes.ts` take them, and so does any other code that
 * reads such a form. `tests/source-rules.spec.ts` fails on a copy elsewhere in `src/`. Each is
 * matched after XSD's whitespace at both ends is removed ({@link trimXsdWhitespace}).
 */
export const LEXICAL_PATTERNS = {
  /** `xsd:boolean`, case-sensitive. */
  boolean: /^(?:true|false|1|0)$/,
  /** `xsd:integer`, and the bounded integer types before their range is checked. */
  integer: /^[+-]?\d+$/,
  decimal: DECIMAL,
  /**
   * The finite values of `xsd:double` and `xsd:float`: a decimal with an optional exponent. Their
   * `INF`, `-INF` and `NaN` are refused (#182).
   */
  floatingPoint: new RegExp(`${DECIMAL.source.slice(0, -1)}(?:[eE][+-]?\\d+)?$`),
  /** `xsd:date` with a four-digit year and without a time zone, as HD takes it. */
  date: /^\d{4}-\d{2}-\d{2}$/,
  /** `xsd:time` without a time zone and with at most six fraction digits, as HD takes it. */
  time: /^\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/,
  /**
   * `xsd:dateTime` with a four-digit year. The time zone is optional here, so that a value without
   * one gets a message of its own; HD refuses it.
   */
  dateTime: /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})?$/,
  hexBinary: /^(?:[0-9A-Fa-f]{2})*$/,
} as const;

/**
 * The value without XSD's whitespace (tab, line feed, carriage return and space) at both ends, as
 * the parse of each datatype of the registry takes it, except `xsd:string`, which keeps its
 * whitespace, and `xsd:anyURI`, which trims as an IRI does (ADR 0009). It gives the verdict of
 * XSD's whitespace collapse: no lexical form here holds whitespace inside, so a value with
 * whitespace inside is refused with or without the collapse. Other whitespace, such as a no-break
 * space, stays. A scan, not a regular expression: `/[\t\n\r ]+$/` tries every position of a long
 * run of spaces inside a value, and replacing every run takes long on a value of many short runs.
 */
export function trimXsdWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isXsdWhitespace(value.charCodeAt(start))) start++;
  while (end > start && isXsdWhitespace(value.charCodeAt(end - 1))) end--;
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

/** Tab, line feed, carriage return or space. */
function isXsdWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}
