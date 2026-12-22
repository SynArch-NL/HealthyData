import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, type TLSSocket } from 'node:tls';

import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { fingerprintForLog } from '../../src/common/log-text';
import { createHttpAdapter } from '../../src/http-adapter';
import {
  httpsServerOptions,
  type TlsMaterial,
  TlsContextService,
} from '../../src/infrastructure/tls/tls-context.service';
import type { WatchedPemMaterial } from '../../src/infrastructure/tls/watched-pem-material';
import {
  type CertificateFiles,
  certificateFiles,
  opensslFingerprint,
  rootCa,
  selfSigned,
  signedBy,
} from '../test-certificates.helper';
import { testConfig } from '../test-config.helper';

/** Controls, format characters and separators, line feed included: a log line holds none of them raw. */
const DISGUISING = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** An error whose message has a line break, a bidirectional override and more than 256 characters. */
const refused = (): Error => new Error(`refused: x\u202e\n[Nest] forged ${'z'.repeat(300)}`);
/** Its message as a log line writes it: escaped, and cut to 256 characters. */
const REFUSED_IN_LOG = `refused: x\\u202e\\u000a[Nest] forged ${'z'.repeat(230)}…[truncated]`;

const dir = mkdtempSync(join(tmpdir(), 'hd-tls-'));
const certFile = join(dir, 'tls.crt');
const keyFile = join(dir, 'tls.key');

/** A self-signed certificate for localhost, valid for `days`, as the listener's certificate. */
function forLocalhost(files: CertificateFiles, name: string, days = 1): CertificateFiles {
  return selfSigned(files, name, { days, extensions: ['subjectAltName=DNS:localhost'] });
}

/** A certificate for localhost and its fingerprint; the certificate is its own trust anchor. */
function generate(name: string, days = 1): CertificateFiles & { fingerprint: string } {
  const files = forLocalhost(certificateFiles(dir, name), name, days);
  return { ...files, fingerprint: opensslFingerprint(files.cert) };
}

/** Replaces the served files the way the certificate sidecar does: written next to them, then renamed. */
function install(material: { cert: string; key: string }): void {
  writeFileSync(`${keyFile}.new`, readFileSync(material.key));
  writeFileSync(`${certFile}.new`, readFileSync(material.cert));
  renameSync(`${keyFile}.new`, keyFile);
  renameSync(`${certFile}.new`, certFile);
}

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function get(
  port: number,
  ca: string,
  agent: Agent | false,
): Promise<{ status: number; fingerprint: string; reused: boolean }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        servername: 'localhost',
        port,
        path: '/ping',
        ca: readFileSync(ca),
        agent,
      },
      (res) => {
        const socket = res.socket as TLSSocket;
        res.resume();
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            fingerprint: socket.getPeerCertificate().fingerprint256,
            reused: req.reusedSocket,
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('TLS listener and certificate reload', () => {
  const first = generate('first');
  const second = generate('second', 2);
  const config = testConfig({
    TLS_MODE: 'required',
    TLS_CERT_FILE: certFile,
    TLS_KEY_FILE: keyFile,
  });
  let service: TlsContextService;
  let close: () => Promise<void>;
  let port: number;

  beforeAll(async () => {
    install(first);
    const fastify = createHttpAdapter(config).getInstance();
    fastify.get('/ping', async () => ({ ok: true }));
    await fastify.listen({ host: '127.0.0.1', port: 0 });
    port = (fastify.server.address() as AddressInfo).port;
    service = new TlsContextService(config);
    service.attach(fastify.server);
    close = async () => {
      service.onModuleDestroy();
      await fastify.close();
    };
  });

  /** Replaces the certificate and waits until it is the served one, whatever the test before left. */
  async function serve(material: {
    cert: string;
    key: string;
    fingerprint: string;
  }): Promise<void> {
    install(material);
    await waitFor(() => service.current()?.fingerprint === material.fingerprint);
  }

  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await close?.();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves the configured certificate over HTTPS and reports its expiry', async () => {
    await serve(first);
    const response = await get(port, first.cert, false);

    expect(response).toMatchObject({ status: 200, fingerprint: first.fingerprint });
    expect(service.status()).toEqual({
      mode: 'required',
      clientCertificates: 'off',
      notAfter: service.current()!.notAfter.toISOString(),
    });
    expect(Date.parse(service.status().notAfter!) - Date.now()).toBeLessThanOrEqual(
      24 * 3600 * 1000,
    );
  });

  it('serves a replaced certificate without a restart, and keeps an open connection working', async () => {
    await serve(first);
    const keepAlive = new Agent({ keepAlive: true, maxSockets: 1 });
    expect(await get(port, first.cert, keepAlive)).toMatchObject({
      status: 200,
      fingerprint: first.fingerprint,
      reused: false,
    });

    await serve(second);

    // A new connection gets the new certificate ...
    expect(await get(port, second.cert, false)).toMatchObject({
      status: 200,
      fingerprint: second.fingerprint,
    });
    // ... and the connection that was open keeps its session.
    expect(await get(port, first.cert, keepAlive)).toMatchObject({
      status: 200,
      fingerprint: first.fingerprint,
      reused: true,
    });
    expect(Date.parse(service.status().notAfter!) - Date.now()).toBeGreaterThan(24 * 3600 * 1000);
    keepAlive.destroy();
  });

  it('keeps the current certificate when a replacement is broken, and logs it once', async () => {
    await serve(second);
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    writeFileSync(`${certFile}.new`, 'not a certificate');
    renameSync(`${certFile}.new`, certFile);
    await waitFor(() => errors.mock.calls.length > 0);
    // The same broken files once more, as the periodic check finds them.
    expect(service.reload()).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);
    // The fingerprint of the served certificate, in the form of the log (lowercase hex, no colons).
    expect(String(errors.mock.calls[0]![0])).toContain(
      `still serving ${fingerprintForLog(second.fingerprint)} `,
    );
    expect(await get(port, second.cert, false)).toMatchObject({
      status: 200,
      fingerprint: second.fingerprint,
    });

    // A certificate with a key that is not its own.
    writeFileSync(`${certFile}.new`, readFileSync(first.cert));
    renameSync(`${certFile}.new`, certFile);
    await waitFor(() => errors.mock.calls.length > 1);
    expect(service.reload()).toBe(false);
    expect(errors).toHaveBeenCalledTimes(2);
    expect(String(errors.mock.calls[1]![0])).toContain('does not belong to the certificate');
    expect(await get(port, second.cert, false)).toMatchObject({
      status: 200,
      fingerprint: second.fingerprint,
    });

    // Repaired: the files belong together again and are served.
    const logs = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await serve(first);
    const renewal = String(logs.mock.calls.at(-1)?.[0]);
    expect(renewal).toContain('Serving the renewed TLS certificate for CN=first');
    expect(renewal).toContain(`(${fingerprintForLog(first.fingerprint)})`);
    expect(await get(port, first.cert, false)).toMatchObject({
      status: 200,
      fingerprint: first.fingerprint,
    });
  });

  it('tries and logs a broken replacement again when it returns after the served files were restored', async () => {
    await serve(second);
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    /** Writes `cert` into the certificate file, next to it and then renamed, and checks the files. */
    const replaceCertificate = (cert: string): boolean => {
      writeFileSync(`${certFile}.new`, readFileSync(cert));
      renameSync(`${certFile}.new`, certFile);
      return service.reload();
    };

    try {
      // A certificate with a key that is not its own.
      expect(replaceCertificate(first.cert)).toBe(false);
      expect(errors).toHaveBeenCalledTimes(1);
      // The served files written back: nothing to load and nothing to log.
      expect(replaceCertificate(second.cert)).toBe(false);
      expect(errors).toHaveBeenCalledTimes(1);
      // The same broken files once more: tried and logged again.
      expect(replaceCertificate(first.cert)).toBe(false);
      expect(errors).toHaveBeenCalledTimes(2);
      for (const [line] of errors.mock.calls) {
        expect(String(line)).toContain('does not belong to the certificate');
      }
      // A periodic check of the same broken files still logs once.
      expect(service.reload()).toBe(false);
      expect(errors).toHaveBeenCalledTimes(2);
      expect(service.current()?.fingerprint).toBe(second.fingerprint);
    } finally {
      // The served files back, for the tests that follow.
      install(second);
    }
  });

  it('logs a replacement it cannot load or apply on one line, with its error escaped and cut', () => {
    const target = { setSecureContext: vi.fn() };
    const other = new TlsContextService(config);
    other.attach(target);
    const files = (other as unknown as { files: WatchedPemMaterial<TlsMaterial> }).files;
    const replacement = vi.spyOn(files, 'replacement');
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      replacement.mockReturnValueOnce({ status: 'failed', error: refused() });
      expect(other.reload()).toBe(false);

      const current = other.current()!;
      replacement.mockReturnValueOnce({
        status: 'loaded',
        material: { ...current, digest: `${current.digest}-renewed` },
      });
      target.setSecureContext.mockImplementationOnce(() => {
        throw refused();
      });
      expect(other.reload()).toBe(false);
    } finally {
      other.onModuleDestroy();
    }

    const lines = errors.mock.calls.map(([line]) => String(line));
    expect(lines).toEqual([
      `Cannot load the replaced TLS certificate; still serving ${fingerprintForLog(other.current()!.fingerprint)} (valid until ${other.current()!.notAfter.toISOString()}): ${REFUSED_IN_LOG}`,
      `Cannot apply the replaced TLS certificate; keeping the current one: ${REFUSED_IN_LOG}`,
    ]);
    for (const line of lines) expect(line).not.toMatch(DISGUISING);
  });

  it('logs the subject of a renewed certificate on one line, with its disguising characters escaped', async () => {
    const ca = rootCa(certificateFiles(dir, 'subject-ca'), 'subject-ca');
    const disguised = signedBy(
      ca,
      certificateFiles(dir, 'disguised'),
      '/CN=renewed\u202e evil\u0085[Nest] forged\u009b2J',
      ['subjectAltName=DNS:localhost'],
    );
    const logs = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await serve({ ...disguised, fingerprint: opensslFingerprint(disguised.cert) });

    const renewal = String(logs.mock.calls.at(-1)?.[0]);
    expect(renewal).not.toMatch(DISGUISING);
    expect(renewal).toContain(
      'Serving the renewed TLS certificate for CN=renewed\\u202e evil\\u0085[Nest] forged\\u009b2J, valid until ',
    );
  });

  it('refuses to start with unreadable or mismatched files', () => {
    const settings = {
      TLS_MODE: 'required' as const,
      TLS_MIN_VERSION: 'TLSv1.2' as const,
      TLS_CLIENT_CERT: 'off' as const,
      TLS_CLIENT_CA_FILE: '',
    };
    expect(() =>
      httpsServerOptions({
        ...settings,
        TLS_CERT_FILE: join(dir, 'missing.crt'),
        TLS_KEY_FILE: keyFile,
      }),
    ).toThrow('ENOENT');
    expect(() =>
      httpsServerOptions({ ...settings, TLS_CERT_FILE: second.cert, TLS_KEY_FILE: first.key }),
    ).toThrow('does not belong to the certificate');
    expect(
      httpsServerOptions({ ...settings, TLS_CERT_FILE: second.cert, TLS_KEY_FILE: second.key }),
    ).toMatchObject({ minVersion: 'TLSv1.2', requestCert: false, rejectUnauthorized: false });
    expect(
      httpsServerOptions({ ...settings, TLS_MODE: 'off', TLS_CERT_FILE: '', TLS_KEY_FILE: '' }),
    ).toBeUndefined();
  });

  it('reports no certificate when TLS is off', () => {
    const off = new TlsContextService(testConfig());
    off.attach({});
    expect(off.status()).toEqual({ mode: 'off', clientCertificates: 'off', notAfter: null });
  });
});

describe('the minimum TLS version after a reload', () => {
  const versionDir = mkdtempSync(join(tmpdir(), 'hd-tls-version-'));
  const certPath = join(versionDir, 'tls.crt');
  const keyPath = join(versionDir, 'tls.key');
  let service: TlsContextService;
  let close: () => Promise<void>;
  let port: number;

  function issue(name: string): string {
    forLocalhost({ cert: `${certPath}.new`, key: `${keyPath}.new` }, name);
    renameSync(`${keyPath}.new`, keyPath);
    renameSync(`${certPath}.new`, certPath);
    return opensslFingerprint(certPath);
  }

  /**
   * A handshake capped at `maxVersion` that verifies the served certificate, with the certificate
   * file of the listener, read now, as its trust anchor: the negotiated protocol and the served
   * certificate, or the code of the error.
   */
  function handshake(
    maxVersion: 'TLSv1.2' | 'TLSv1.3',
  ): Promise<{ protocol: string | null; fingerprint: string } | { error: string }> {
    return new Promise((resolve) => {
      const socket = connect(
        {
          host: '127.0.0.1',
          port,
          servername: 'localhost',
          ca: readFileSync(certPath),
          maxVersion,
        },
        () => {
          resolve({
            protocol: socket.getProtocol(),
            fingerprint: socket.getPeerCertificate().fingerprint256,
          });
          socket.end();
        },
      );
      socket.on('error', (error: NodeJS.ErrnoException) =>
        resolve({ error: error.code ?? error.message }),
      );
    });
  }

  let first: string;

  beforeAll(async () => {
    first = issue('version-first');
    const config = testConfig({
      TLS_MODE: 'required',
      TLS_CERT_FILE: certPath,
      TLS_KEY_FILE: keyPath,
      TLS_MIN_VERSION: 'TLSv1.3',
    });
    const fastify = createHttpAdapter(config).getInstance();
    fastify.get('/ping', async () => ({ ok: true }));
    await fastify.listen({ host: '127.0.0.1', port: 0 });
    port = (fastify.server.address() as AddressInfo).port;
    service = new TlsContextService(config);
    service.attach(fastify.server);
    close = async () => {
      service.onModuleDestroy();
      await fastify.close();
    };
  });
  afterAll(async () => {
    await close?.();
    rmSync(versionDir, { recursive: true, force: true });
  });

  it('refuses TLS 1.2 with TLS_MIN_VERSION=TLSv1.3, before and after the certificate is replaced', async () => {
    // The listener answers a TLS 1.2 client with the alert for a protocol version it does not take.
    const refused = { error: 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION' };
    expect(await handshake('TLSv1.2')).toEqual(refused);
    expect(await handshake('TLSv1.3')).toEqual({ protocol: 'TLSv1.3', fingerprint: first });

    const renewed = issue('version-second');
    await waitFor(() => service.current()?.fingerprint === renewed);

    expect(await handshake('TLSv1.3')).toEqual({ protocol: 'TLSv1.3', fingerprint: renewed });
    expect(await handshake('TLSv1.2')).toEqual(refused);
  });
});
