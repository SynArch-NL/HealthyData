import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { CLIENT_ID_PATTERN } from './auth.config';

export interface BearerCredential {
  clientId: string;
  secret: string;
}

/** RFC 6750 `b64token`: the characters a bearer credential may consist of. */
const B64TOKEN = /^[A-Za-z0-9\-._~+/]+=*$/;
const BEARER = /^Bearer +(\S+)$/i;
/** SHA-256 of the empty string: compared against when the client is unknown, so the time is the same. */
const PLACEHOLDER_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/**
 * Parses `Authorization: Bearer <clientId>.<secret>`, splitting on the first `.`. Returns
 * `undefined` for anything else; the caller answers every such case with the same `401`.
 */
export function parseBearer(header: string | undefined): BearerCredential | undefined {
  const token = header === undefined ? undefined : BEARER.exec(header.trim())?.[1];

  if (token === undefined || !B64TOKEN.test(token)) {
    return undefined;
  }

  const separator = token.indexOf('.');
  const clientId = token.slice(0, separator);
  const secret = token.slice(separator + 1);

  if (separator < 0 || !CLIENT_ID_PATTERN.test(clientId) || secret === '') {
    return undefined;
  }

  return { clientId, secret };
}

/** Lowercase hex SHA-256 of the secret's UTF-8 bytes: the value of `secretHashes`. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/**
 * Whether the secret hashes to one of the configured hashes. Every hash is compared in constant
 * time, also after a match, so the time does not tell which hash of a rotation matched. Without
 * hashes (an unknown client, or a certificate-only client) it compares against a placeholder and
 * returns false.
 */
export function matchSecret(secretHashes: readonly string[] | undefined, secret: string): boolean {
  const presented = createHash('sha256').update(secret, 'utf8').digest();
  let matched = false;

  for (const hash of secretHashes?.length ? secretHashes : [PLACEHOLDER_HASH]) {
    const expected = Buffer.from(hash, 'hex');
    const equal = expected.length === presented.length && timingSafeEqual(expected, presented);
    matched = equal || matched;
  }

  return matched && Boolean(secretHashes?.length);
}

/**
 * Compares two strings in constant time, also when their lengths differ: both are hashed first, so
 * neither the comparison nor an early return reveals the length of the expected value.
 */
export function safeEqual(presented: string, expected: string): boolean {
  const left = createHash('sha256').update(presented, 'utf8').digest();
  const right = createHash('sha256').update(expected, 'utf8').digest();

  return timingSafeEqual(left, right) && presented.length === expected.length;
}

/** A new client secret: 32 random bytes as base64url without padding (43 characters). */
export function generateSecret(): string {
  return randomBytes(32).toString('base64url');
}

/** Whether a secret can be sent in a bearer header (`b64token`, no `.` needed, no whitespace). */
export function isUsableSecret(secret: string): boolean {
  return secret !== '' && B64TOKEN.test(secret);
}
