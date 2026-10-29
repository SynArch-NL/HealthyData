import { boundedText, escapeLogText, LOG_TEXT_MAX_LENGTH, routeForLog } from '../common/log-text';

/** The most characters a caller-chosen text keeps in an audit line. */
export const AUDIT_TEXT_MAX_LENGTH = LOG_TEXT_MAX_LENGTH;

export { boundedText, routeForLog as auditRoute };

/**
 * The JSON of an audit line, with the characters that can disguise a line in a log viewer written
 * as `\uXXXX` escapes (`escapeLogText`; `JSON.stringify` already escapes C0). It parses to the same
 * value, so a reader that compares values is unaffected; JSON syntax itself is ASCII, so only string
 * contents are touched.
 */
export function auditJson(line: Record<string, unknown>): string {
  return escapeLogText(JSON.stringify(line));
}
