import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fingerprintForLog } from '../../src/common/log-text';
import { DatabaseService } from '../../src/infrastructure/db/database.service';
import {
  certificateFiles,
  opensslFingerprint,
  opensslNotAfter,
  selfSigned,
} from '../test-certificates.helper';
import { testConfig } from '../test-config.helper';

/** A stand-in for pg's Pool that records what DatabaseService does with it. */
const fake = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;

  class FakePool {
    static failNextQuery: Error | undefined;
    readonly options: {
      max: number;
      keepAlive?: boolean;
      keepAliveInitialDelayMillis?: number;
      ssl: { cert?: Buffer; key?: Buffer; ca?: Buffer } | false;
    };
    readonly queries: string[] = [];
    readonly listeners = new Map<string, Listener[]>();
    checkedOut = 0;
    ended = false;

    constructor(options: FakePool['options']) {
      this.options = options;
      // Each pool generation has the pool for the work and one of one connection for /health.
      (options.max === 1 ? healthPools : pools).push(this);
    }

    on(event: string, listener: Listener): this {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
      return this;
    }

    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }

    async query(sql: string) {
      this.assertOpen();
      const failure = FakePool.failNextQuery;
      if (failure) {
        FakePool.failNextQuery = undefined;
        throw failure;
      }
      this.queries.push(sql);
      return { rows: [], rowCount: 0 };
    }

    async connect() {
      this.assertOpen();
      this.checkedOut += 1;
      return {
        query: async (sql: string) => {
          this.queries.push(sql);
          return { rows: [], rowCount: 0 };
        },
        release: () => {
          this.checkedOut -= 1;
        },
        on: () => undefined,
        off: () => undefined,
      };
    }

    async end() {
      // pg-pool serves no waiting request after end(); DatabaseService must not end a pool in use.
      if (this.checkedOut > 0) throw new Error('ended while a client was checked out');
      this.ended = true;
    }

    private assertOpen() {
      if (this.ended) throw new Error('Cannot use a pool after calling end on the pool');
    }
  }

  const pools: FakePool[] = [];
  const healthPools: FakePool[] = [];
  return { FakePool, pools, healthPools };
});

vi.mock('pg', () => ({ Pool: fake.FakePool }));

const dir = mkdtempSync(join(tmpdir(), 'hd-pool-rotation-'));
const caFile = join(dir, 'root_ca.crt');
const certFile = join(dir, 'db-client.crt');
const keyFile = join(dir, 'db-client.key');

const root = selfSigned(certificateFiles(dir, 'root'), 'root', { days: 3 });
const first = selfSigned(certificateFiles(dir, 'first'), 'onedb', { days: 1 });
const renewed = selfSigned(certificateFiles(dir, 'renewed'), 'onedb', { days: 2 });

/** Replaces the files the way the certificate sidecar does: written next to them, then renamed. */
function install(material: { cert: string; key: string }): void {
  writeFileSync(`${keyFile}.new`, readFileSync(material.key));
  writeFileSync(`${certFile}.new`, readFileSync(material.cert));
  renameSync(`${keyFile}.new`, keyFile);
  renameSync(`${certFile}.new`, certFile);
}

function notAfter(certificate: { cert: string }): string {
  return opensslNotAfter(certificate.cert);
}

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const config = testConfig({
  DB_HOST: 'postgres.hd-dev.test',
  DB_NAME: 'onedb',
  DB_USER: 'onedb',
  DB_SSL_MODE: 'verify-full',
  DB_SSL_CA: caFile,
  DB_SSL_CERT: certFile,
  DB_SSL_KEY: keyFile,
});

describe('database pool rotation on a renewed client certificate', () => {
  let service: DatabaseService;
  let errors: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    writeFileSync(caFile, readFileSync(root.cert));
    install(first);
    fake.pools.length = 0;
    fake.healthPools.length = 0;
    fake.FakePool.failNextQuery = undefined;
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    service = new DatabaseService(config);
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    vi.restoreAllMocks();
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('connects with the CA, the client certificate and its key, and reports them', async () => {
    expect(fake.pools).toHaveLength(1);
    expect(fake.pools[0]!.options.ssl).toMatchObject({
      rejectUnauthorized: true,
      ca: readFileSync(root.cert),
      cert: readFileSync(first.cert),
      key: readFileSync(first.key),
    });
    expect(fake.healthPools).toHaveLength(1);
    // A connection that goes silent while idle is noticed by TCP keepalive.
    for (const pool of [...fake.pools, ...fake.healthPools])
      expect(pool.options).toMatchObject({ keepAlive: true, keepAliveInitialDelayMillis: 10_000 });
    expect(fake.healthPools[0]!.options.ssl).toMatchObject({
      rejectUnauthorized: true,
      ca: readFileSync(root.cert),
      cert: readFileSync(first.cert),
      key: readFileSync(first.key),
    });
    expect(await service.ping()).toMatchObject({
      status: 'ok',
      ssl: {
        mode: 'verify-full',
        serverCertificateNotAfter: null,
        clientCertificateNotAfter: notAfter(first),
      },
    });
  });

  it('records the expiry of the server certificate from the handshake of a new connection', () => {
    const tlsClient = {
      connection: {
        stream: { getPeerCertificate: () => ({ valid_to: 'Oct 24 06:00:00 2026 GMT' }) },
      },
    };
    fake.pools[0]!.emit('connect', tlsClient);
    expect(service.sslStatus().serverCertificateNotAfter).toBe('2026-10-24T06:00:00.000Z');

    // A connection without TLS changes nothing.
    fake.pools[0]!.emit('connect', { connection: { stream: {} } });
    expect(service.sslStatus().serverCertificateNotAfter).toBe('2026-10-24T06:00:00.000Z');
  });

  it('moves new work to a new pool, keeps a running transaction on its pool and ends the old pool after it', async () => {
    const [old] = fake.pools;
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const transaction = service.transaction(async (executor) => {
      await executor.query('SELECT 1');
      await paused;
      await executor.query('SELECT 3');
      return 'committed';
    });
    await waitFor(() => old!.queries.includes('SELECT 1'));

    install(renewed);
    expect(await service.reload()).toBe(true);

    const [, next] = fake.pools;
    expect(fake.pools).toHaveLength(2);
    expect(next!.options.ssl).toMatchObject({
      cert: readFileSync(renewed.cert),
      key: readFileSync(renewed.key),
    });
    // The new pool connected before it took over.
    expect(next!.queries).toEqual(['select 1 as healthy']);
    expect(service.sslStatus().clientCertificateNotAfter).toBe(notAfter(renewed));

    // New work goes to the new pool; the old one stays open for the transaction.
    await service.query('SELECT 2');
    expect(next!.queries).toContain('SELECT 2');
    expect(old!.queries).not.toContain('SELECT 2');
    expect(old!.ended).toBe(false);

    resume();
    await expect(transaction).resolves.toBe('committed');
    expect(old!.queries).toEqual(['BEGIN', 'SELECT 1', 'SELECT 3', 'COMMIT']);
    await waitFor(() => old!.ended);
    expect(next!.ended).toBe(false);
    // The health pool of a generation goes with it, and the new one checks with the renewed files.
    expect(fake.healthPools.map((pool) => pool.ended)).toEqual([true, false]);
    expect(fake.healthPools[1]!.options.ssl).toMatchObject({ cert: readFileSync(renewed.cert) });
    await service.ping();
    expect(fake.healthPools[1]!.queries).toEqual(['select 1 as healthy']);
  });

  it('ends the old pool at once when nothing runs on it', async () => {
    install(renewed);
    expect(await service.reload()).toBe(true);
    await waitFor(() => fake.pools[0]!.ended);
    expect(fake.pools[1]!.ended).toBe(false);
  });

  it('does nothing while the files are unchanged', async () => {
    expect(await service.reload()).toBe(false);
    expect(fake.pools).toHaveLength(1);
  });

  it('keeps the current pool when the replaced files cannot be loaded, and logs it once', async () => {
    // The renewed certificate with the old key: they do not belong together.
    writeFileSync(`${certFile}.new`, readFileSync(renewed.cert));
    renameSync(`${certFile}.new`, certFile);

    expect(await service.reload()).toBe(false);
    expect(await service.reload()).toBe(false);
    expect(fake.pools).toHaveLength(1);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]![0])).toContain('does not belong to the certificate');
    // The certificate in use, its fingerprint in the form of the log (lowercase hex, no colons).
    expect(String(errors.mock.calls[0]![0])).toContain(
      `(${fingerprintForLog(opensslFingerprint(first.cert))})`,
    );
    await service.query('SELECT 2');
    expect(fake.pools[0]!.queries).toContain('SELECT 2');

    // Repaired: the key follows.
    install(renewed);
    expect(await service.reload()).toBe(true);
    expect(fake.pools).toHaveLength(2);
  });

  it('tries and logs replaced files that cannot be loaded again when they return after the files in use were restored', async () => {
    /** Writes `cert` into the certificate file, next to it and then renamed, and checks the files. */
    const replaceCertificate = (cert: string): Promise<boolean> => {
      writeFileSync(`${certFile}.new`, readFileSync(cert));
      renameSync(`${certFile}.new`, certFile);
      return service.reload();
    };

    // The renewed certificate with the old key: they do not belong together.
    expect(await replaceCertificate(renewed.cert)).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);
    // The files in use written back: nothing to load and nothing to log.
    expect(await replaceCertificate(first.cert)).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);
    // The same files that cannot be loaded once more: tried and logged again.
    expect(await replaceCertificate(renewed.cert)).toBe(false);
    expect(errors).toHaveBeenCalledTimes(2);
    for (const [line] of errors.mock.calls) {
      expect(String(line)).toContain('does not belong to the certificate');
    }
    // A periodic check of the same files still logs once.
    expect(await service.reload()).toBe(false);
    expect(errors).toHaveBeenCalledTimes(2);
    expect(fake.pools).toHaveLength(1);
  });

  it('keeps the current pool when the new one cannot connect, and tries again', async () => {
    install(renewed);
    fake.FakePool.failNextQuery = new Error('certificate authentication failed for user "onedb"');

    expect(await service.reload()).toBe(false);
    expect(fake.pools).toHaveLength(2);
    expect(fake.pools[1]!.ended).toBe(true);
    expect(fake.pools[0]!.ended).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]![0])).toContain('certificate authentication failed');
    expect(String(errors.mock.calls[0]![0])).toContain(
      `(${fingerprintForLog(opensslFingerprint(renewed.cert))})`,
    );
    expect(service.sslStatus().clientCertificateNotAfter).toBe(notAfter(first));

    // The next check tries again and succeeds.
    expect(await service.reload()).toBe(true);
    expect(fake.pools).toHaveLength(3);
    await service.query('SELECT 2');
    expect(fake.pools[2]!.queries).toContain('SELECT 2');
    await waitFor(() => fake.pools[0]!.ended);
  });

  it('logs replaced files that cannot connect again when they return after the files in use were restored', async () => {
    const refused = () => {
      fake.FakePool.failNextQuery = new Error('certificate authentication failed for user "onedb"');
    };

    // The renewed files load, but PostgreSQL refuses them: one line.
    install(renewed);
    refused();
    expect(await service.reload()).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);
    // Tried again while they stay, and not logged again.
    refused();
    expect(await service.reload()).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);
    // The files in use written back: nothing to try and nothing to log.
    install(first);
    expect(await service.reload()).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);
    // The same renewed files once more, still refused: logged again.
    install(renewed);
    refused();
    expect(await service.reload()).toBe(false);
    expect(errors).toHaveBeenCalledTimes(2);
    for (const [line] of errors.mock.calls) {
      expect(String(line)).toContain('Cannot connect with the replaced database TLS files');
    }
    // Each pool built for them is ended; the first one serves.
    expect(fake.pools).toHaveLength(4);
    await waitFor(() => fake.pools.slice(1).every((pool) => pool.ended));
    expect(fake.pools[0]!.ended).toBe(false);
  });

  it('notices a renewal by itself', async () => {
    install(renewed);
    await waitFor(() => fake.pools.length === 2 && fake.pools[0]!.ended);
    expect(service.sslStatus().clientCertificateNotAfter).toBe(notAfter(renewed));
  });

  it('ends every pool on shutdown, a retired one included', async () => {
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const transaction = service.transaction(async () => paused);
    await waitFor(() => fake.pools[0]!.queries.includes('BEGIN'));
    install(renewed);
    expect(await service.reload()).toBe(true);
    resume();
    await transaction;

    await service.onModuleDestroy();
    expect(fake.pools.map((pool) => pool.ended)).toEqual([true, true]);
    expect(fake.healthPools.map((pool) => pool.ended)).toEqual([true, true]);
  });
});

describe('database pool without TLS', () => {
  it('connects without TLS, watches nothing and reports no certificates', async () => {
    fake.pools.length = 0;
    fake.healthPools.length = 0;
    const service = new DatabaseService(testConfig());
    expect(fake.pools[0]!.options.ssl).toBe(false);
    expect(await service.reload()).toBe(false);
    expect((await service.ping()).ssl).toEqual({
      mode: 'disable',
      serverCertificateNotAfter: null,
      clientCertificateNotAfter: null,
    });
    await service.onModuleDestroy();
  });
});
