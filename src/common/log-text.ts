import type { FastifyRequest } from 'fastify';

/**
 * Characters that can break or disguise a log line in a viewer or a terminal: control characters
 * (C0, DEL, C1), format characters (bidirectional overrides, zero-width characters) and line or
 * paragraph separators, the classes `x-on-behalf-of` refuses.
 */
const DISGUISING = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** The most characters a caller-chosen text keeps in a log line. */
export const LOG_TEXT_MAX_LENGTH = 256;

function escaped(character: string): string {
  return Array.from({ length: character.length }, (_, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`).join('');
}

/**
 * `text` with the characters above written as `\uXXXX` escapes. With `keepLineBreaks`, line feeds
 * and tabs stay, for a stack trace whose lines HD itself separates.
 */
export function escapeLogText(text: string, keepLineBreaks = false): string {
  return text.replace(DISGUISING, (character) => (keepLineBreaks && (character === '\n' || character === '\t') ? character : escaped(character)));
}

/**
 * A text the caller chose (a certificate's CN, a client id, the path of a request that matches no
 * route), cut to `LOG_TEXT_MAX_LENGTH` characters and marked when cut, so that one request cannot
 * make HD write an arbitrarily long line.
 */
export function boundedText(text: string): string {
  const characters = Array.from(text);
  return characters.length <= LOG_TEXT_MAX_LENGTH ? text : `${characters.slice(0, LOG_TEXT_MAX_LENGTH).join('')}…[truncated]`;
}

/**
 * The route of a log line: the matched pattern, which carries no data values, or the bounded path
 * of a request that matches none.
 */
export function routeForLog(request: FastifyRequest): string {
  return request.routeOptions?.url ?? boundedText(request.url);
}
