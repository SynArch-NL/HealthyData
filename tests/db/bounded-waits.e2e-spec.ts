import { ServiceUnavailableException } from '@nestjs/common';
import { createServer, type Server } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { parseEnv } from '../../src/validation/env.schema';
import { validationLock } from '../../src/validation/shacl/core-dataset';
import { configureOneDbTestEnv, ensureOneDbTestDatabase } from '../onedb-test-db';

const LOCK_KEYS = "classid = 184702 AND objid = 1 AND objsubid = 2 AND locktype = 'advisory'";

function service(overrides: Record<string, string> = {}): DatabaseService {
  return new DatabaseService(parseEnv({ ...process.env, ...overrides }));
}

async function rejection(promise: Promise<unknown>): Promise<{ status: number; body: unknown; ms: number }> {
  const startedAt = Date.now();
  try {
    await promise;
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    const exception = error as ServiceUnavailableException;
    return { status: exception.getStatus(), body: exception.getResponse(), ms: Date.now() - startedAt };
  }
  throw new Error('expected a rejection');
}

/** A promise and the function that settles it, to hold a transaction open. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

describe('Limits on waiting for PostgreSQL', () => {
  const services: DatabaseService[] = [];
  let admin: DatabaseService;
  const make = (overrides: Record<string, string> = {}) => {
    const created = service(overrides);
    services.push(created);
    return created;
  };

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    admin = make();
  });
  afterAll(async () => {
    await Promise.all(services.map((created) => created.onModuleDestroy()));
  });

  describe('a statement that runs longer than DB_STATEMENT_TIMEOUT_MS', () => {
    it('is cancelled by PostgreSQL and answers 503 StatementTimeout, outside and inside a transaction', async () => {
      const database = make({ DB_STATEMENT_TIMEOUT_MS: '200' });

      const outside = await rejection(database.query('SELECT pg_sleep(5)'));
      expect(outside.body).toEqual({ code: 'StatementTimeout', message: 'Database statement time limit exceeded', retryable: false });
      expect(outside.ms).toBeLessThan(2000);

      const inside = await rejection(database.transaction((executor) => executor.query('SELECT pg_sleep(5)')));
      expect(inside.body).toMatchObject({ code: 'StatementTimeout' });

      // Nothing of it keeps running on the server.
      const running = await admin.query<{ count: string }>("SELECT count(*)::text AS count FROM pg_stat_activity WHERE query = 'SELECT pg_sleep(5)' AND state = 'active'");
      expect(running.rows[0]!.count).toBe('0');
      expect((await database.query<{ one: number }>('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
    });
  });

  describe('a pool without a free connection', () => {
    it('answers 503 DatabaseUnavailable after DB_POOL_ACQUIRE_TIMEOUT_MS, while /health still reaches the database', async () => {
      const database = make({ DB_POOL_MAX: '1', DB_POOL_ACQUIRE_TIMEOUT_MS: '200' });
      const held = gate();
      const holding = database.transaction(() => held.opened);
      await new Promise((resolve) => setTimeout(resolve, 50));

      const read = await rejection(database.query('SELECT 1'));
      expect(read.body).toEqual({ code: 'DatabaseUnavailable', message: 'Database is unavailable', retryable: true });
      expect(read.ms).toBeLessThan(1500);
      expect((await rejection(database.transaction((executor) => executor.query('SELECT 1')))).body).toMatchObject({ code: 'DatabaseUnavailable' });
      expect(await database.ping()).toMatchObject({ status: 'ok' });

      held.open();
      await holding;
      expect((await database.query<{ one: number }>('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
    });
  });

  describe('a database that cannot be reached', () => {
    let silent: Server;
    afterEach(() => silent?.close());

    it('answers 503 DatabaseUnavailable instead of 500, for a refused and for a silent connection', async () => {
      // A port that nothing listens on: the connection is refused.
      const closed = createServer();
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
      const closedPort = String((closed.address() as { port: number }).port);
      await new Promise((resolve) => closed.close(resolve));
      const refused = make({ DB_PORT: closedPort });
      expect((await rejection(refused.query('SELECT 1'))).body).toMatchObject({ code: 'DatabaseUnavailable', retryable: true });
      expect((await rejection(refused.transaction((executor) => executor.query('SELECT 1')))).body).toMatchObject({ code: 'DatabaseUnavailable' });
      await expect(refused.ping()).rejects.toMatchObject({ message: 'Database is unavailable' });

      // A server that accepts the connection and never answers: connecting is bounded too.
      silent = createServer(() => undefined);
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const hanging = make({ DB_PORT: String((silent.address() as { port: number }).port), DB_POOL_ACQUIRE_TIMEOUT_MS: '200' });
      const attempt = await rejection(hanging.query('SELECT 1'));
      expect(attempt.body).toMatchObject({ code: 'DatabaseUnavailable' });
      expect(attempt.ms).toBeLessThan(1500);
    });
  });

  describe('transactions that wait for the validation lock', () => {
    it('wait in the process with at most one connection, and answer 503 LockTimeout within DB_LOCK_TIMEOUT_MS', async () => {
      const database = make({ DB_POOL_MAX: '2', DB_LOCK_TIMEOUT_MS: '600' });
      const held = gate();
      const holding = admin.transaction(async (executor) => {
        await executor.query(validationLock);
        await held.opened;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));

      const startedAt = Date.now();
      const writers = Array.from({ length: 4 }, () => database.exclusiveTransaction(validationLock, (executor) => executor.query('SELECT 1')));
      await new Promise((resolve) => setTimeout(resolve, 200));
      // One writer waits in PostgreSQL; the others wait in the process, so reads still get a connection.
      const waiting = await admin.query<{ count: string }>(`SELECT count(*)::text AS count FROM pg_locks WHERE ${LOCK_KEYS} AND NOT granted`);
      expect(waiting.rows[0]!.count).toBe('1');
      expect((await database.query<{ one: number }>('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);

      const outcomes = await Promise.all(writers.map((writer) => rejection(writer)));
      for (const outcome of outcomes) {
        expect(outcome.body).toEqual({ code: 'LockTimeout', message: 'Timed out waiting for the validation lock', retryable: true });
      }
      // The limit covers the wait in the process and in PostgreSQL together.
      expect(Date.now() - startedAt).toBeLessThan(1500);

      held.open();
      await holding;
      const after = await database.exclusiveTransaction(validationLock, (executor) => executor.query<{ one: number }>('SELECT 1 AS one'));
      expect(after.rows).toEqual([{ one: 1 }]);
    });

    it('answers LockTimeout when statement_timeout ends the wait first', async () => {
      const database = make({ DB_LOCK_TIMEOUT_MS: '5000', DB_STATEMENT_TIMEOUT_MS: '200' });
      const held = gate();
      const holding = admin.transaction(async (executor) => {
        await executor.query(validationLock);
        await held.opened;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));

      const outcome = await rejection(database.exclusiveTransaction(validationLock, (executor) => executor.query('SELECT 1')));
      expect(outcome.body).toMatchObject({ code: 'LockTimeout', retryable: true });
      expect(outcome.ms).toBeLessThan(2000);

      held.open();
      await holding;
    });

    it('frees the queue for the next caller when a transaction fails', async () => {
      const database = make({ DB_LOCK_TIMEOUT_MS: '2000' });
      await expect(database.exclusiveTransaction(validationLock, () => Promise.reject(new ServiceUnavailableException('failed')))).rejects.toThrow('failed');
      const next = await database.exclusiveTransaction(validationLock, (executor) => executor.query<{ one: number }>('SELECT 1 AS one'));
      expect(next.rows).toEqual([{ one: 1 }]);
    });
  });
});
