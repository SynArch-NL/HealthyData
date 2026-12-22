import { createHash, createPrivateKey, X509Certificate } from 'node:crypto';

import { errorMessage } from '../../common/errors/error-message';
import { escapeLogText } from '../../common/log-text';
import { type FileWatch, watchFiles } from '../files/watch-files';

/**
 * The PEM files of a certificate and its key that a sidecar or a systemd timer renews while HD
 * runs, and their reload: the listener's (`TlsContextService`) and the database client's
 * (`DatabaseService`, through `pg-ssl-options.ts`). Each owner says what it reads and how it
 * checks the content; this file recognises changed content, reports a replacement that does not
 * load once, and watches the files.
 */

/** SHA-256 over PEM content, to recognise unchanged files without parsing them. */
export function contentDigest(parts: readonly (Buffer | undefined)[]): string {
  const hash = createHash('sha256');
  for (const part of parts) {
    hash.update(part ?? '').update('\0');
  }
  return hash.digest('hex');
}

/**
 * `contentDigest` over what `read` returns now, or a text naming why it cannot be read, which no
 * digest of content equals: a cheap check for the watcher.
 */
export function currentDigest(read: () => readonly (Buffer | undefined)[]): string {
  try {
    return contentDigest(read());
  } catch (error: unknown) {
    return `unreadable: ${errorMessage(error)}`;
  }
}

/** A certificate as HD's log and `/health` describe it. */
export interface CertificateSummary {
  /**
   * The subject on one line, as a log line writes it: its line feeds become `, ` and the characters
   * that can disguise a line are escaped (`escapeLogText`).
   */
  subject: string;
  notAfter: Date;
  /** Node's `fingerprint256` (`AB:CD:…`); a log line prints it with `fingerprintForLog`. */
  fingerprint: string;
}

/**
 * Parses a certificate, checks that the key belongs to it and describes it. Throws otherwise:
 * with `variable`, the error of a certificate that does not parse names the setting and its file.
 */
export function checkCertificatePair(
  pem: { cert: Buffer; key: Buffer },
  files: { cert: string; key: string },
  variable?: string,
): CertificateSummary {
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(pem.cert);
  } catch (error: unknown) {
    if (variable === undefined) {
      throw error;
    }
    throw new Error(
      `${variable} (${files.cert}) holds no readable PEM certificate: ${errorMessage(error)}`,
    );
  }
  if (!certificate.checkPrivateKey(createPrivateKey(pem.key))) {
    throw new Error(`the key in ${files.key} does not belong to the certificate in ${files.cert}`);
  }
  return {
    subject: escapeLogText(certificate.subject.replace(/\n/g, ', ')),
    notAfter: new Date(certificate.validTo),
    fingerprint: certificate.fingerprint256,
  };
}

/** What a set of watched PEM files consists of, for `WatchedPemMaterial`. */
export interface PemSource<T> {
  /** The files a renewal replaces; the folders of these are watched. */
  files: readonly string[];
  /** The content the digest covers, read now, without parsing it. */
  read(): readonly (Buffer | undefined)[];
  /** Reads and checks the content; throws when it cannot be used. Its digest covers `read()`. */
  load(): T;
}

/** The outcome of a check of the files. */
export type PemReplacement<T> =
  | { status: 'unchanged' }
  | { status: 'failed'; error: unknown }
  | { status: 'loaded'; material: T };

/**
 * Watched PEM files and their reload. A replacement that fails to load is reported, and the same
 * content is not tried again while a check finds the files unchanged, so a periodic check of broken
 * files costs a hash and nothing more. A check that finds other content (another replacement, or
 * the files in use written back) forgets it, so broken files that return are reported again.
 */
export class WatchedPemMaterial<T extends { readonly digest: string }> {
  /** Content of the last replacement that failed to load. */
  private failedDigest: string | undefined;

  constructor(private readonly source: PemSource<T>) {}

  /** SHA-256 over the files as they are now (`currentDigest`). */
  digest(): string {
    return currentDigest(() => this.source.read());
  }

  /**
   * Loads the files again when their content differs from `current`'s and from the last
   * replacement that failed to load. `failed` comes once for the same content, until a check finds
   * other content: `current`'s, or another replacement.
   */
  replacement(current: T): PemReplacement<T> {
    const digest = this.digest();
    if (digest === current.digest) {
      this.failedDigest = undefined;
      return { status: 'unchanged' };
    }
    if (digest === this.failedDigest) {
      return { status: 'unchanged' };
    }

    let material: T;
    try {
      material = this.source.load();
    } catch (error: unknown) {
      this.failedDigest = digest;
      return { status: 'failed', error };
    }

    this.failedDigest = undefined;
    return material.digest === current.digest
      ? { status: 'unchanged' }
      : { status: 'loaded', material };
  }

  /**
   * Calls `onChange` when the files may have changed (`watchFiles`: folder events, debounced, and
   * a periodic check). Undefined when there is no file to watch.
   */
  watch(onChange: () => void, warn: (message: string) => void): FileWatch | undefined {
    return this.source.files.length > 0 ? watchFiles(this.source.files, onChange, warn) : undefined;
  }
}
