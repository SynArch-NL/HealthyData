/** `xsd:decimal`: digits with an optional fraction, `1.` and `.5` included, and no exponent. */
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * The lexical forms of the literal datatypes that HD stores in a table of their own, each declared
 * once (#140): the parses of `literal-datatypes.ts` take them, and so does any other code that
 * reads such a form. `tests/source-rules.spec.ts` fails on a copy elsewhere in `src/`. Each is
 * matched after XSD's whitespace collapse ({@link collapseWhitespace}).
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
 * XSD's whitespace collapse, which every datatype of the registry but `xsd:string` applies before
 * its lexical form is checked: a tab, line feed or carriage return becomes a space, a run of spaces
 * one space, and the spaces at both ends go.
 */
export function collapseWhitespace(value: string): string {
  return value.replace(/[\t\n\r ]+/g, ' ').replace(/^ | $/g, '');
}
