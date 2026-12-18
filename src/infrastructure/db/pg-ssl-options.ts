import { createHash, createPrivateKey, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { checkServerIdentity, type ConnectionOptions, createSecureContext } from 'node:tls';

import type { AppConfig } from '../../validation/env.schema';

/**
 * TLS of HD's PostgreSQL connections (phase 1b.1 of the authentication plan). `DatabaseService`,
 * `scripts/seed.ts` and the test bootstrap (`tests/onedb-test-db.ts`) all build their `ssl` option
 * here, so no path connects with weaker settings than the configuration asks for.
 */
export const DB_SSL_MODES = ['disable', 'require', 'verify-full'] as const;
export type DbSslMode = (typeof DB_SSL_MODES)[number];

export type PgSslSettings = Pick<
  AppConfig,
  'DB_HOST' | 'DB_SSL_MODE' | 'DB_SSL_CA' | 'DB_SSL_CERT' | 'DB_SSL_KEY' | 'DB_SSL_SERVERNAME'
>;

/**
 * The name `verify-full` checks PostgreSQL's certificate against: `DB_HOST`, or `DB_SSL_SERVERNAME`
 * when `DB_HOST` is an IP address. node-postgres verifies a DNS name in `DB_HOST` itself, so the
 * override has no effect there.
 */
export function pgVerifiedName(
  settings: Pick<PgSslSettings, 'DB_HOST' | 'DB_SSL_SERVERNAME'>,
): string {
  return isIP(settings.DB_HOST) !== 0 && settings.DB_SSL_SERVERNAME
    ? settings.DB_SSL_SERVERNAME
    : settings.DB_HOST;
}

/** `DB_SSL_CA` holds PEM content when it contains a PEM block, and names a file otherwise. */
export function isPemContent(value: string): boolean {
  return value.includes('-----BEGIN ');
}

/** HD's client certificate as `/health` and the log report it. */
export interface PgClientCertificate {
  subject: string;
  notAfter: Date;
  fingerprint: string;
}

/** What the connections of one pool use, read and checked once. */
export interface PgSslMaterial {
  mode: DbSslMode;
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
  clientCertificate: PgClientCertificate | null;
  /** SHA-256 over the CA, certificate and key in use, to recognise unchanged files. */
  digest: string;
}

interface PgSslContent {
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
}

/**
 * The files a renewal replaces and HD watches: the client certificate and key, and the CA when it
 * is given as a path and verified. Empty with `disable`.
 */
export function pgSslWatchedFiles(settings: PgSslSettings): string[] {
  if (settings.DB_SSL_MODE === 'disable') {
    return [];
  }

  return [
    ...(settings.DB_SSL_MODE === 'verify-full' &&
    settings.DB_SSL_CA &&
    !isPemContent(settings.DB_SSL_CA)
      ? [settings.DB_SSL_CA]
      : []),
    ...(settings.DB_SSL_CERT ? [settings.DB_SSL_CERT] : []),
    ...(settings.DB_SSL_KEY ? [settings.DB_SSL_KEY] : []),
  ];
}

/** SHA-256 over the files as they are now; a cheap check for the watcher. */
export function pgSslDigest(settings: PgSslSettings): string {
  try {
    return contentDigest(readContent(settings));
  } catch (error: unknown) {
    return `unreadable: ${errorMessage(error)}`;
  }
}

/**
 * Reads the CA, client certificate and key the mode uses and checks them: the CA and the
 * certificate parse, the key belongs to the certificate, and Node can build a TLS context from
 * them. Throws otherwise, naming the variable.
 */
export function loadPgSslMaterial(settings: PgSslSettings): PgSslMaterial {
  const content = readContent(settings);

  if (content.ca) {
    try {
      new X509Certificate(content.ca);
    } catch (error: unknown) {
      throw new Error(
        `DB_SSL_CA (${describeCa(settings.DB_SSL_CA)}) holds no readable PEM certificate: ${errorMessage(error)}`,
      );
    }
  }

  let clientCertificate: PgClientCertificate | null = null;
  if (content.cert && content.key) {
    let certificate: X509Certificate;
    try {
      certificate = new X509Certificate(content.cert);
    } catch (error: unknown) {
      throw new Error(
        `DB_SSL_CERT (${settings.DB_SSL_CERT}) holds no readable PEM certificate: ${errorMessage(error)}`,
      );
    }
    if (!certificate.checkPrivateKey(createPrivateKey(content.key))) {
      throw new Error(
        `the key in ${settings.DB_SSL_KEY} does not belong to the certificate in ${settings.DB_SSL_CERT}`,
      );
    }
    clientCertificate = {
      subject: certificate.subject.replace(/\n/g, ', '),
      notAfter: new Date(certificate.validTo),
      fingerprint: certificate.fingerprint256,
    };
  }

  if (settings.DB_SSL_MODE !== 'disable') {
    createSecureContext({ ...content });
  }

  return {
    mode: settings.DB_SSL_MODE,
    ...content,
    clientCertificate,
    digest: contentDigest(content),
  };
}

/**
 * The `ssl` option of a `pg` client or pool:
 *
 * - `disable`: `false`, no TLS;
 * - `require`: TLS without verifying the server (`rejectUnauthorized: false`);
 * - `verify-full`: the server's certificate must chain to `DB_SSL_CA` and name `DB_HOST`.
 *
 * With `require` and `verify-full`, HD presents its client certificate when `DB_SSL_CERT` and
 * `DB_SSL_KEY` are set. `verify-full` checks the certificate against `pgVerifiedName` itself and
 * ignores the name Node passes. Node checks against `servername`, else `host`, else the DNS name
 * the socket connected to, else `localhost`. node-postgres sets `servername` to a DNS `DB_HOST`
 * itself, replacing HD's, and since 8.23.1 also passes `host`. Before that, Node checked an IP
 * address without `DB_SSL_SERVERNAME` against `localhost`, so without this check a certificate for
 * `localhost` would have passed; since 8.23.1 Node checks the same name as `pgVerifiedName`. HD
 * keeps its own check so that the verified name does not depend on the node-postgres version, which
 * `package.json` allows from 8.13.1, and is decided in one place.
 */
export function pgSslOptions(
  settings: PgSslSettings,
  material: PgSslMaterial = loadPgSslMaterial(settings),
): false | ConnectionOptions {
  const client = material.cert && material.key ? { cert: material.cert, key: material.key } : {};

  switch (settings.DB_SSL_MODE) {
    case 'disable':
      return false;
    case 'require':
      return { rejectUnauthorized: false, ...client };
    case 'verify-full': {
      const name = pgVerifiedName(settings);
      return {
        rejectUnauthorized: true,
        ...(material.ca ? { ca: material.ca } : {}),
        ...client,
        ...(settings.DB_SSL_SERVERNAME ? { servername: settings.DB_SSL_SERVERNAME } : {}),
        checkServerIdentity: (_hostname, certificate) => checkServerIdentity(name, certificate),
      };
    }
  }
}

function readContent(settings: PgSslSettings): PgSslContent {
  if (settings.DB_SSL_MODE === 'disable') {
    return {};
  }

  return {
    ...(settings.DB_SSL_MODE === 'verify-full' && settings.DB_SSL_CA
      ? { ca: readCa(settings.DB_SSL_CA) }
      : {}),
    ...(settings.DB_SSL_CERT && settings.DB_SSL_KEY
      ? { cert: readFileSync(settings.DB_SSL_CERT), key: readFileSync(settings.DB_SSL_KEY) }
      : {}),
  };
}

/**
 * PEM content as given (a `\n` escape, as in a one-line `.env` value, counts as a newline), or the
 * file it names.
 */
function readCa(value: string): Buffer {
  return isPemContent(value) ? Buffer.from(value.replace(/\\n/g, '\n')) : readFileSync(value);
}

function describeCa(value: string): string {
  return isPemContent(value) ? 'PEM content' : value;
}

function contentDigest(content: PgSslContent): string {
  const hash = createHash('sha256');
  for (const part of [content.ca, content.cert, content.key]) {
    hash.update(part ?? '').update('\0');
  }
  return hash.digest('hex');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
