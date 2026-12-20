import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Certificates for the tests and for scripts/smoke-tls.ts, made with the openssl command. A spec file
// takes its certificates from here and runs no openssl of its own (tests/source-rules.spec.ts). This
// file imports nothing of Vitest, so a script can use it.

/** A certificate and its key, as the paths of their PEM files. */
export interface CertificateFiles {
  cert: string;
  key: string;
}

/** A new EC key on P-256, without a passphrase. */
const EC_KEY = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'];

/**
 * Runs openssl and returns what it writes to its standard output. A native Windows openssl reads
 * its arguments in the ANSI code page unless told to take UTF-8, which a subject with characters
 * beyond ASCII needs; other platforms ignore the variable.
 */
function openssl(...args: string[]): string {
  return execFileSync('openssl', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, OPENSSL_WIN32_UTF8: '1' },
  });
}

/** The files `<name>.crt` and `<name>.key` in `dir`. */
export function certificateFiles(dir: string, name: string): CertificateFiles {
  return { cert: join(dir, `${name}.crt`), key: join(dir, `${name}.key`) };
}

export interface SelfSignedOptions {
  /** Days of validity, from now; default 1. */
  days?: number;
  /** Extensions, each in the syntax of `openssl req -addext`. */
  extensions?: readonly string[];
}

/**
 * A self-signed certificate with the CN given and a new key (`openssl req -x509`), written to
 * `files`. It is its own trust anchor: a CA by OpenSSL's default (`CA:TRUE`), without the key usage
 * that `rootCa` adds.
 */
export function selfSigned(
  files: CertificateFiles,
  commonName: string,
  { days = 1, extensions = [] }: SelfSignedOptions = {},
): CertificateFiles {
  openssl(
    'req',
    '-x509',
    ...EC_KEY,
    '-keyout',
    files.key,
    '-out',
    files.cert,
    '-days',
    String(days),
    '-subj',
    `/CN=${commonName}`,
    ...extensions.flatMap((extension) => ['-addext', extension]),
  );
  return files;
}

/** A root CA with the CN given, valid for `days` (default 2), written to `files`. */
export function rootCa(files: CertificateFiles, commonName: string, days = 2): CertificateFiles {
  return selfSigned(files, commonName, {
    days,
    extensions: ['basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign,cRLSign'],
  });
}

/**
 * A certificate that `ca` signs, valid for a day, with a new key, written to `files`: the subject
 * (`/CN=…`, in UTF-8) and the extensions given, one per line in the syntax of an openssl
 * configuration file. The request and the extensions go into files next to the certificate.
 */
export function signedBy(
  ca: CertificateFiles,
  files: CertificateFiles,
  subject: string,
  extensions: readonly string[],
): CertificateFiles {
  const csr = `${files.cert}.csr`;
  const ext = `${files.cert}.ext`;
  writeFileSync(ext, `${extensions.join('\n')}\n`);
  openssl('req', '-new', '-utf8', ...EC_KEY, '-keyout', files.key, '-out', csr, '-subj', subject);
  openssl(
    'x509',
    '-req',
    '-in',
    csr,
    '-CA',
    ca.cert,
    '-CAkey',
    ca.key,
    '-CAcreateserial',
    '-days',
    '1',
    '-out',
    files.cert,
    '-extfile',
    ext,
  );
  return files;
}

/**
 * The SHA-256 fingerprint of a certificate file, by openssl: uppercase hex with colons, the form of
 * Node's `fingerprint256`.
 */
export function opensslFingerprint(cert: string): string {
  return openssl('x509', '-in', cert, '-noout', '-fingerprint', '-sha256').trim().split('=')[1]!;
}

/** The expiry of a certificate file, by openssl, as ISO 8601. */
export function opensslNotAfter(cert: string): string {
  const end = openssl('x509', '-in', cert, '-noout', '-enddate').trim().split('=')[1]!;
  return new Date(end).toISOString();
}
