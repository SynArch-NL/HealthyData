import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { createHash, createPrivateKey, X509Certificate } from 'node:crypto';
import { type FSWatcher, readFileSync, watch } from 'node:fs';
import type { ServerOptions } from 'node:https';
import { dirname } from 'node:path';
import { createSecureContext, type SecureContextOptions } from 'node:tls';

import type { AppConfig } from '../../config/env.schema';
import { APP_CONFIG } from '../../config/config.constants';

export type TlsSettings = Pick<
  AppConfig,
  | 'TLS_MODE'
  | 'TLS_CERT_FILE'
  | 'TLS_KEY_FILE'
  | 'TLS_MIN_VERSION'
  | 'TLS_CLIENT_CERT'
  | 'TLS_CLIENT_CA_FILE'
>;

/** What `/health` reports about the listener. */
export interface TlsStatus {
  mode: AppConfig['TLS_MODE'];
  clientCertificates: AppConfig['TLS_CLIENT_CERT'];
  /** Expiry of the certificate the listener serves now (ISO 8601); null without TLS. */
  notAfter: string | null;
}

/**
 * The certificate and key of the listener, checked to belong together, and the root of its clients.
 */
export interface TlsMaterial {
  cert: Buffer;
  key: Buffer;
  /** TLS_CLIENT_CA_FILE when client certificates are requested: the roots they must chain to. */
  clientCa?: Buffer;
  notAfter: Date;
  subject: string;
  fingerprint: string;
  /** SHA-256 over the files, to recognise unchanged content. */
  digest: string;
}

/**
 * A server whose TLS context can be replaced while it runs: Node's `https.Server` and `tls.Server`.
 */
export interface SecureContextTarget {
  setSecureContext(options: SecureContextOptions): void;
}

const RELOAD_DEBOUNCE_MS = 500;

function isSecureContextTarget(server: object): server is SecureContextTarget {
  return typeof (server as Partial<SecureContextTarget>).setSecureContext === 'function';
}
const RELOAD_POLL_MS = 10_000;

/** SHA-256 over the files, to recognise unchanged content without parsing it. */
function contentDigest(...files: Buffer[]): string {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file).update('\0');
  }
  return hash.digest('hex');
}

/**
 * The files of the listener: its certificate and key, and the root of its clients when they present
 * certificates.
 */
function listenerFiles(settings: TlsSettings): string[] {
  return [
    settings.TLS_CERT_FILE,
    settings.TLS_KEY_FILE,
    ...(settings.TLS_CLIENT_CERT !== 'off' ? [settings.TLS_CLIENT_CA_FILE] : []),
  ];
}

/**
 * Reads the listener's certificate and key and checks them: both parse, the key belongs to the
 * certificate, and Node can build a TLS context from them. With client certificates
 * (`TLS_CLIENT_CERT` optional or required) it reads `TLS_CLIENT_CA_FILE` too, which must hold a
 * certificate. Throws otherwise.
 */
export function loadTlsMaterial(settings: TlsSettings): TlsMaterial {
  const cert = readFileSync(settings.TLS_CERT_FILE);
  const key = readFileSync(settings.TLS_KEY_FILE);
  const certificate = new X509Certificate(cert);

  if (!certificate.checkPrivateKey(createPrivateKey(key))) {
    throw new Error(
      `the key in ${settings.TLS_KEY_FILE} does not belong to the certificate in ${settings.TLS_CERT_FILE}`,
    );
  }

  let clientCa: Buffer | undefined;
  if (settings.TLS_CLIENT_CERT !== 'off') {
    clientCa = readFileSync(settings.TLS_CLIENT_CA_FILE);
    try {
      new X509Certificate(clientCa);
    } catch (error: unknown) {
      throw new Error(
        `${settings.TLS_CLIENT_CA_FILE} (TLS_CLIENT_CA_FILE) holds no certificate: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  createSecureContext({ cert, key, ...(clientCa ? { ca: clientCa } : {}) });

  return {
    cert,
    key,
    ...(clientCa ? { clientCa } : {}),
    notAfter: new Date(certificate.validTo),
    subject: certificate.subject.replace(/\n/g, ', '),
    fingerprint: certificate.fingerprint256,
    digest: contentDigest(cert, key, ...(clientCa ? [clientCa] : [])),
  };
}

/** The `https` options of the listener (`createHttpAdapter`), or undefined without TLS. */
export function httpsServerOptions(settings: TlsSettings): ServerOptions | undefined {
  if (settings.TLS_MODE !== 'required') {
    return undefined;
  }

  const material = loadTlsMaterial(settings);

  return {
    cert: material.cert,
    key: material.key,
    minVersion: settings.TLS_MIN_VERSION,
    // With TLS_CLIENT_CERT optional or required, the handshake asks for a client certificate and
    // OpenSSL verifies it against TLS_CLIENT_CA_FILE. The connection is not refused over it: the
    // guard judges the verdict and answers 401 with a body, and public routes such as /health stay
    // reachable without a certificate.
    requestCert: settings.TLS_CLIENT_CERT !== 'off',
    ...(material.clientCa ? { ca: material.clientCa } : {}),
    rejectUnauthorized: false,
  };
}

/**
 * Owns the listener's TLS context: loads the certificate (and the root of the client
 * certificates) at startup, watches the files (the certificate sidecar or a systemd timer replaces
 * them on every renewal) and swaps the context of the running server with `setSecureContext`.
 * Existing connections keep their session; new handshakes get the new certificate and root. A
 * replacement that cannot be loaded keeps the current context and logs an error; it never takes the
 * listener down.
 */
@Injectable()
export class TlsContextService implements OnModuleDestroy {
  private readonly logger = new Logger('TlsContext');
  private material: TlsMaterial | undefined;
  private target: SecureContextTarget | undefined;
  private watchers: FSWatcher[] = [];
  private poll: NodeJS.Timeout | undefined;
  private debounce: NodeJS.Timeout | undefined;
  /**
   * Content of the last replacement that failed to load, so it is reported once, not on every poll.
   */
  private failedDigest: string | undefined;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    if (config.TLS_MODE === 'required') {
      this.material = loadTlsMaterial(config);
    }
  }

  status(): TlsStatus {
    return {
      mode: this.config.TLS_MODE,
      clientCertificates: this.config.TLS_CLIENT_CERT,
      notAfter: this.material ? this.material.notAfter.toISOString() : null,
    };
  }

  /** The certificate served now, for tests and diagnostics. */
  current(): Readonly<TlsMaterial> | undefined {
    return this.material;
  }

  /**
   * Serves this service's certificate on the server and keeps it current. Call it once, after the
   * application is created and before it listens.
   */
  attach(server: object): void {
    if (this.config.TLS_MODE !== 'required' || !this.material) {
      return;
    }
    if (!isSecureContextTarget(server)) {
      throw new Error(
        'TLS_MODE=required, but the HTTP server is not an HTTPS server (createHttpAdapter was not given the TLS settings)',
      );
    }

    const target = server;
    this.target = target;
    target.setSecureContext(this.secureContextOptions(this.material));

    const directories = new Set(listenerFiles(this.config).map((file) => dirname(file)));
    for (const directory of directories) {
      try {
        // Renewals replace the files by rename or rewrite them; both show as events on the folder.
        const watcher = watch(directory, () => this.scheduleReload());
        watcher.on('error', (error) =>
          this.logger.warn(
            `Watching ${directory} failed (${error.message}); checking every ${RELOAD_POLL_MS / 1000} s`,
          ),
        );
        watcher.unref();
        this.watchers.push(watcher);
      } catch (error: unknown) {
        this.logger.warn(
          `Cannot watch ${directory} (${error instanceof Error ? error.message : String(error)}); checking every ${RELOAD_POLL_MS / 1000} s`,
        );
      }
    }
    // Bind mounts on some platforms deliver no file events; a periodic check covers them.
    this.poll = setInterval(() => this.reload(), RELOAD_POLL_MS);
    this.poll.unref();
  }

  /**
   * Loads the files again and swaps the context when their content has changed. Returns whether
   * the served certificate changed. Unchanged files, and a replacement that already failed, cost a
   * hash of the files and nothing more.
   */
  reload(): boolean {
    if (!this.target || !this.material) {
      return false;
    }

    const digest = this.fileDigest();
    if (digest === this.material.digest || digest === this.failedDigest) {
      return false;
    }

    let next: TlsMaterial;
    try {
      next = loadTlsMaterial(this.config);
    } catch (error: unknown) {
      this.failedDigest = digest;
      this.logger.error(
        `Cannot load the replaced TLS certificate; still serving ${this.material.fingerprint} (valid until ${this.material.notAfter.toISOString()}): ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }

    this.failedDigest = undefined;
    if (next.digest === this.material.digest) {
      return false;
    }

    try {
      this.target.setSecureContext(this.secureContextOptions(next));
    } catch (error: unknown) {
      this.logger.error(
        `Cannot apply the replaced TLS certificate; keeping the current one: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }

    const certificateChanged = next.fingerprint !== this.material.fingerprint;
    this.material = next;
    this.logger.log(
      certificateChanged
        ? `Serving the renewed TLS certificate for ${next.subject}, valid until ${next.notAfter.toISOString()} (${next.fingerprint})`
        : `Loaded the replaced root of the client certificates (${this.config.TLS_CLIENT_CA_FILE})`,
    );
    return true;
  }

  onModuleDestroy(): void {
    for (const watcher of this.watchers) {
      watcher.close();
    }
    this.watchers = [];
    clearInterval(this.poll);
    clearTimeout(this.debounce);
    this.target = undefined;
  }

  private scheduleReload(): void {
    // A renewal touches several files in a row; load once they have settled.
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.reload(), RELOAD_DEBOUNCE_MS);
    this.debounce.unref();
  }

  private secureContextOptions(material: TlsMaterial): SecureContextOptions {
    return {
      cert: material.cert,
      key: material.key,
      minVersion: this.config.TLS_MIN_VERSION,
      ...(material.clientCa ? { ca: material.clientCa } : {}),
    };
  }

  private fileDigest(): string {
    try {
      return contentDigest(...listenerFiles(this.config).map((file) => readFileSync(file)));
    } catch (error: unknown) {
      return `unreadable: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}
