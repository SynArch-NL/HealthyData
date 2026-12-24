import type { FastifyRequest } from 'fastify';

/**
 * Characters that can break or disguise a log line in a viewer or a terminal: control characters
 * (C0, DEL, C1), format characters (bidirectional overrides, zero-width characters, the soft
 * hyphen) and line or paragraph separators. `x-on-behalf-of` refuses them.
 */
const DISGUISING = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** Whether `text` has a character that can break or disguise a log line: it is not printable. */
export function hasDisguisingCharacter(text: string): boolean {
  // search() ignores the g flag and leaves lastIndex as it was.
  return text.search(DISGUISING) !== -1;
}

/** The most characters a caller-chosen text keeps in a log line. */
export const LOG_TEXT_MAX_LENGTH = 256;

/**
 * The most characters of a stack whose first line cannot be told apart from its frames, and of a
 * text that HD and its configuration wrote, not a caller.
 */
export const LONG_LOG_TEXT_MAX_LENGTH = 4096;

function escaped(character: string): string {
  return Array.from(
    { length: character.length },
    (_, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`,
  ).join('');
}

/**
 * `text` with the characters above written as `\uXXXX` escapes. With `keepLineBreaks`, line feeds
 * and tabs stay, for a stack trace whose lines HD itself separates.
 */
export function escapeLogText(text: string, keepLineBreaks = false): string {
  return text.replace(DISGUISING, (character) =>
    keepLineBreaks && (character === '\n' || character === '\t') ? character : escaped(character),
  );
}

/**
 * A text the caller chose (a certificate's CN, a client id, the path of a request that matches no
 * route), cut to `LOG_TEXT_MAX_LENGTH` characters and marked when cut, so that one request cannot
 * make HD write an arbitrarily long line.
 */
export function boundedText(text: string, maxLength = LOG_TEXT_MAX_LENGTH): string {
  const characters = Array.from(text);
  return characters.length <= maxLength
    ? text
    : `${characters.slice(0, maxLength).join('')}…[truncated]`;
}

/**
 * The stack of an error for a log line, or undefined for something that is no `Error` with a stack.
 * Its first line is `name: message`, and the message can quote a caller's value (one PostgreSQL
 * refused, for example), so that line is bounded and escaped completely, line feeds included; only
 * the frames below it keep their line breaks. A stack that does not begin with that line (its name
 * or message changed after it was captured) is escaped completely and bounded as a whole.
 * `headerMaxLength` bounds the first line: longer only for a message that no caller wrote.
 */
export function stackForLog(
  error: unknown,
  headerMaxLength = LOG_TEXT_MAX_LENGTH,
): string | undefined {
  if (!(error instanceof Error) || typeof error.stack !== 'string') {
    return undefined;
  }
  const { stack } = error;
  const header = Error.prototype.toString.call(error);
  if (header !== '' && stack.startsWith(header)) {
    return (
      escapeLogText(boundedText(header, headerMaxLength)) +
      escapeLogText(stack.slice(header.length), true)
    );
  }
  return escapeLogText(boundedText(stack, LONG_LOG_TEXT_MAX_LENGTH));
}

/**
 * The route of a log line: the matched pattern, which carries no data values, or the bounded path
 * of a request that matches none. The path ends where the router ends it, at a `?` or a `#`: what
 * follows can carry data values as well (#104).
 */
export function routeForLog(request: FastifyRequest): string {
  return request.routeOptions?.url ?? boundedText(request.url.split(/[?#]/, 1)[0] ?? '');
}

/**
 * A certificate's SHA-256 fingerprint as every log line of HD prints it: lowercase hex without
 * colons, as `step certificate fingerprint` prints it, so it compares directly with a certificate
 * file. `fingerprint256` is Node's form (`AB:CD:…`).
 */
export function fingerprintForLog(fingerprint256: string): string {
  return fingerprint256.replaceAll(':', '').toLowerCase();
}
