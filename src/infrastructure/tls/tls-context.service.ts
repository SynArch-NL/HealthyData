import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { ServerOptions } from 'node:https';
import { createSecureContext, type SecureContextOptions } from 'node:tls';

import { errorMessage } from '../../common/errors/error-message';
import { boundedText, escapeLogText, fingerprintForLog } from '../../common/log-text';
import type { TlsHealthStatus } from '../../domain/health/health-status';
import type { AppConfig } from '../../config/env.schema';
import { APP_CONFIG } from '../../config/config.constants';
import type { FileWatch } from '../files/watch-files';
import { checkCertificatePair, contentDigest, WatchedPemMaterial } from './watched-pem-material';

export type TlsSettings = Pick<
  AppConfig,
  | 'TLS_MODE'
  | 'TLS_CERT_FILE'
  | 'TLS_KEY_FILE'
  | 'TLS_MIN_VERSION'
  | 'TLS_CLIENT_CERT'
  | 'TLS_CLIENT_CA_FILE'
>;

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
  /** Node's `fingerprint256` (`AB:CD:…`); the log prints it with `fingerprintForLog`. */
  fingerprint: string;
  /** SHA-256 over the files (`contentDigest`), to recognise unchanged content. */
  digest: string;
}

/**
 * A server whose TLS context can be replaced while it runs: Node's `https.Server` and `tls.Server`.
 */
export interface SecureContextTarget {
  setSecureContext(options: SecureContextOptions): void;
}

function isSecureContextTarget(server: object): server is SecureContextTarget {
  return typeof (server as Partial<SecureContextTarget>).setSecureContext === 'function';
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
  const certificate = checkCertificatePair(
    { cert, key },
    { cert: settings.TLS_CERT_FILE, key: settings.TLS_KEY_FILE },
  );

  let clientCa: Buffer | undefined;
  if (settings.TLS_CLIENT_CERT !== 'off') {
    clientCa = readFileSync(settings.TLS_CLIENT_CA_FILE);
    try {
      new X509Certificate(clientCa);
    } catch (error: unknown) {
      throw new Error(
        `${settings.TLS_CLIENT_CA_FILE} (TLS_CLIENT_CA_FILE) holds no certificate: ${errorMessage(error)}`,
      );
    }
  }
  createSecureContext({ cert, key, ...(clientCa ? { ca: clientCa } : {}) });

  return {
    cert,
    key,
    ...(clientCa ? { clientCa } : {}),
    ...certificate,
    digest: contentDigest([cert, key, ...(clientCa ? [clientCa] : [])]),
  };
}

/** The listener's files as `WatchedPemMaterial` reads and loads them. */
function watchedListenerFiles(settings: TlsSettings): WatchedPemMaterial<TlsMaterial> {
  const files = listenerFiles(settings);
  return new WatchedPemMaterial({
    files,
    read: () => files.map((file) => readFileSync(file)),
    load: () => loadTlsMaterial(settings),
  });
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
  private readonly files: WatchedPemMaterial<TlsMaterial>;
  private fileWatch: FileWatch | undefined;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.files = watchedListenerFiles(config);
    if (config.TLS_MODE === 'required') {
      this.material = loadTlsMaterial(config);
    }
  }

  status(): TlsHealthStatus {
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
    this.fileWatch = this.files.watch(
      () => this.reload(),
      (message) => this.logger.warn(message),
    );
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

    const replacement = this.files.replacement(this.material);
    if (replacement.status === 'failed') {
      this.logger.error(
        `Cannot load the replaced TLS certificate; still serving ${fingerprintForLog(this.material.fingerprint)} (valid until ${this.material.notAfter.toISOString()}): ${escapeLogText(boundedText(errorMessage(replacement.error)))}`,
      );
      return false;
    }
    if (replacement.status === 'unchanged') {
      return false;
    }

    const next = replacement.material;
    try {
      this.target.setSecureContext(this.secureContextOptions(next));
    } catch (error: unknown) {
      this.logger.error(
        `Cannot apply the replaced TLS certificate; keeping the current one: ${escapeLogText(boundedText(errorMessage(error)))}`,
      );
      return false;
    }

    const certificateChanged = next.fingerprint !== this.material.fingerprint;
    this.material = next;
    this.logger.log(
      certificateChanged
        ? `Serving the renewed TLS certificate for ${next.subject}, valid until ${next.notAfter.toISOString()} (${fingerprintForLog(next.fingerprint)})`
        : `Loaded the replaced root of the client certificates (${this.config.TLS_CLIENT_CA_FILE})`,
    );
    return true;
  }

  onModuleDestroy(): void {
    this.fileWatch?.close();
    this.fileWatch = undefined;
    this.target = undefined;
  }

  private secureContextOptions(material: TlsMaterial): SecureContextOptions {
    return {
      cert: material.cert,
      key: material.key,
      minVersion: this.config.TLS_MIN_VERSION,
      ...(material.clientCa ? { ca: material.clientCa } : {}),
    };
  }
}
