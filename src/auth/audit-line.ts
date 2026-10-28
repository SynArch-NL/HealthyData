import type { FastifyRequest } from 'fastify';

/**
 * Characters that `JSON.stringify` leaves as they are but that can break or disguise a log line in
 * a viewer: control characters beyond C0 (DEL, C1), format characters (bidirectional overrides,
 * zero-width characters) and line or paragraph separators, the classes `x-on-behalf-of` refuses.
 */
const DISGUISING = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** The most characters a caller-chosen text keeps in an audit line. */
export const AUDIT_TEXT_MAX_LENGTH = 256;

/**
 * The JSON of an audit line, with the characters above written as `\uXXXX` escapes. It parses to
 * the same value, so a reader that compares values is unaffected; JSON syntax itself is ASCII, so
 * only string contents are touched.
 */
export function auditJson(line: Record<string, unknown>): string {
  return JSON.stringify(line).replace(DISGUISING, (character) =>
    Array.from({ length: character.length }, (_, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`).join(''),
  );
}

/**
 * A text the caller chose (a certificate's CN, a client id, the path of a request that matches no
 * route), cut to `AUDIT_TEXT_MAX_LENGTH` characters and marked when cut, so that one request cannot
 * make HD write an arbitrarily long line.
 */
export function boundedText(text: string): string {
  const characters = Array.from(text);
  return characters.length <= AUDIT_TEXT_MAX_LENGTH ? text : `${characters.slice(0, AUDIT_TEXT_MAX_LENGTH).join('')}…[truncated]`;
}

/** The route of an audit line: the matched pattern, or the bounded path of a request that matches none. */
export function auditRoute(request: FastifyRequest): string {
  return request.routeOptions?.url ?? boundedText(request.url);
}
