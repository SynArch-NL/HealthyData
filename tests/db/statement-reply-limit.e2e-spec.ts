import { ServiceUnavailableException } from '@nestjs/common';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { parseEnv } from '../../src/validation/env.schema';
import { validationLock } from '../../src/validation/shacl/core-dataset';
import { configureOneDbTestEnv, ensureOneDbTestDatabase } from '../onedb-test-db';

// A statement whose reply never comes, from a server or proxy that keeps the connection open without
// answering, waited until TCP gave up, minutes later, and held the validation lock's queue meanwhile
// (#169). HD now ends such a connection after DB_STATEMENT_TIMEOUT_MS and a grace of five seconds.
const STATEMENT_TIMEOUT_MS = 300;
const REPLY_LIMIT_MS = STATEMENT_TIMEOUT_MS + 5_000;

/** A proxy between HD and PostgreSQL that can stop forwarding PostgreSQL's replies. */
interface SilentProxy {
  port: number;
  silence(): void;
  resume(): void;
  close(): Promise<void>;
}

async function silentProxy(): Promise<SilentProxy> {
  const sockets: Socket[] = [];
  let silent = false;
  const server: Server = createServer((client) => {
    const upstream = connect(Number(process.env.DB_PORT), process.env.DB_HOST);
    sockets.push(client, upstream);
    client.pipe(upstream);
    // While silent, PostgreSQL's replies are dropped: the connection stays open and nothing arrives.
    upstream.on('data', (chunk: Buffer) => {
      if (!silent) client.write(chunk);
    });
    client.on('error', () => undefined);
    upstream.on('error', () => undefined);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as { port: number }).port,
    silence: () => {
      silent = true;
    },
    resume: () => {
      silent = false;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function settle<T>(promise: Promise<T>): Promise<{ value?: T; error?: unknown; ms: number }> {
  const startedAt = Date.now();
  try {
    return { value: await promise, ms: Date.now() - startedAt };
  } catch (error: unknown) {
    return { error, ms: Date.now() - startedAt };
  }
}

describe('A statement whose reply never comes', () => {
  const services: DatabaseService[] = [];
  let proxy: SilentProxy;
  let admin: DatabaseService;
  const make = (overrides: Record<string, string> = {}) => {
    const created = new DatabaseService(parseEnv({ ...process.env, ...overrides }));
    services.push(created);
    return created;
  };
  const throughProxy = (overrides: Record<string, string> = {}) =>
    make({ DB_HOST: '127.0.0.1', DB_PORT: String(proxy.port), DB_STATEMENT_TIMEOUT_MS: String(STATEMENT_TIMEOUT_MS), ...overrides });

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    admin = make();
    proxy = await silentProxy();
  });
  afterAll(async () => {
    proxy?.resume();
    await Promise.all(services.map((created) => created.onModuleDestroy()));
    await proxy?.close();
  });

  // The replies stop at BEGIN, at a statement under the validation lock, or at COMMIT.
  it.each(['BEGIN', 'a statement', 'COMMIT'] as const)('ends the connection of a write whose reply to %s never comes, answers 503, and lets the next write through', async (at) => {
    const database = throughProxy({ DB_LOCK_TIMEOUT_MS: '30000' });
    await database.exclusiveTransaction(validationLock, (executor) => executor.query('SELECT 1'));

    if (at === 'BEGIN') proxy.silence();
    const first = settle(database.exclusiveTransaction(validationLock, async (executor) => {
      if (at === 'a statement') proxy.silence();
      const result = await executor.query("SELECT 'statement-reply-limit'");
      if (at === 'COMMIT') proxy.silence();
      return result;
    }));
    // The second write waits for the first in the process.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = settle(database.exclusiveTransaction(validationLock, (executor) => executor.query<{ two: number }>('SELECT 2 AS two')));

    const failed = await first;
    proxy.resume();
    expect(failed.error).toBeInstanceOf(ServiceUnavailableException);
    expect(failed.error).toMatchObject({ message: 'Database connection lost' });
    expect(failed.ms).toBeGreaterThanOrEqual(REPLY_LIMIT_MS - 200);
    expect(failed.ms).toBeLessThan(REPLY_LIMIT_MS + 2_000);

    // Ending the connection ended the backend's transaction, and with it the lock.
    const next = await second;
    expect(next.error).toBeUndefined();
    expect(next.value?.rows).toEqual([{ two: 2 }]);
    expect(next.ms).toBeLessThan(REPLY_LIMIT_MS + 3_000);
  }, 20_000);

  it('ends the connection of a read and answers 503; the pool does not reuse it', async () => {
    const database = throughProxy({ DB_POOL_MAX: '1' });
    await database.query('SELECT 1');
    proxy.silence();
    const failed = await settle(database.query('SELECT 1'));
    proxy.resume();
    expect(failed.error).toBeInstanceOf(ServiceUnavailableException);
    expect(failed.error).toMatchObject({ message: 'Database connection lost' });
    expect(failed.ms).toBeLessThan(REPLY_LIMIT_MS + 2_000);
    expect((await database.query<{ one: number }>('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
  }, 20_000);

  it('leaves a statement that PostgreSQL cancels to PostgreSQL: 503 StatementTimeout, and the transaction keeps its connection', async () => {
    const database = throughProxy({ DB_POOL_MAX: '1' });
    const pid = (await database.transaction((executor) => executor.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))).rows[0]!.pid;
    const cancelled = await settle(database.transaction((executor) => executor.query('SELECT pg_sleep(5)')));
    expect(cancelled.error).toMatchObject({ response: { code: 'StatementTimeout' } });
    expect(cancelled.ms).toBeLessThan(2_000);
    const after = await database.transaction((executor) => executor.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'));
    expect(after.rows[0]!.pid).toBe(pid);
  });
});

describe('A transaction left idle', () => {
  const services: DatabaseService[] = [];
  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
  });
  afterAll(async () => {
    await Promise.all(services.map((created) => created.onModuleDestroy()));
  });

  // A transaction of an HD process that has gone keeps its locks until PostgreSQL ends the session.
  it('is ended by PostgreSQL after the longest validation and a grace, which frees the validation lock', async () => {
    const config = { SHACL_AUDIT_TIMEOUT_MS: '300', SHACL_MUTATION_TIMEOUT_MS: '200' };
    const database = new DatabaseService(parseEnv({ ...process.env, ...config }));
    const other = new DatabaseService(parseEnv({ ...process.env, DB_LOCK_TIMEOUT_MS: '20000' }));
    services.push(database, other);
    const limit = 300 + 200 + 5_000;

    const held = settle(database.exclusiveTransaction(validationLock, async (executor) => {
      const setting = await executor.query<{ value: string }>("SELECT current_setting('idle_in_transaction_session_timeout') AS value");
      expect(setting.rows).toEqual([{ value: `${limit}ms` }]);
      // Idle in the transaction, as while the SHACL worker validates, but longer than any validation.
      await new Promise((resolve) => setTimeout(resolve, limit + 1_000));
      return executor.query('SELECT 1');
    }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const waiting = settle(other.exclusiveTransaction(validationLock, (executor) => executor.query<{ two: number }>('SELECT 2 AS two')));

    const got = await waiting;
    expect(got.error).toBeUndefined();
    expect(got.ms).toBeLessThan(limit + 1_000);
    const ended = await held;
    expect(ended.error).toMatchObject({ message: 'Database connection lost' });
  }, 20_000);
});
