import { ServiceUnavailableException } from '@nestjs/common';
import { connect, createServer, type Server, type Socket } from 'node:net';
import type { Client } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { parseEnv } from '../../src/config/env.schema';
import { validationLock } from '../../src/validation/shacl/core-dataset';
import {
  asRole,
  configureOneDbTestEnv,
  connectAsSuperuser,
  ensureOneDbTestDatabase,
} from '../onedb-test-db';

const LOCK_KEYS = "classid = 184702 AND objid = 1 AND objsubid = 2 AND locktype = 'advisory'";

function service(overrides: Record<string, string> = {}): DatabaseService {
  return new DatabaseService(parseEnv({ ...process.env, ...overrides }));
}

async function rejection(
  promise: Promise<unknown>,
): Promise<{ status: number; body: unknown; ms: number }> {
  const startedAt = Date.now();
  try {
    await promise;
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    const exception = error as ServiceUnavailableException;
    return {
      status: exception.getStatus(),
      body: exception.getResponse(),
      ms: Date.now() - startedAt,
    };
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
  /** Sees and ends the sessions of the others, which `onedb_api` may not. */
  let superuser: Client;
  const make = (overrides: Record<string, string> = {}) => {
    const created = service(overrides);
    services.push(created);
    return created;
  };

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    admin = make();
    superuser = await connectAsSuperuser();
  });
  afterAll(async () => {
    await superuser?.end();
    await Promise.all(services.map((created) => created.onModuleDestroy()));
  });

  describe('a statement that runs longer than DB_STATEMENT_TIMEOUT_MS', () => {
    it('is cancelled by PostgreSQL and answers 503 StatementTimeout, outside and inside a transaction', async () => {
      const database = make({ DB_STATEMENT_TIMEOUT_MS: '200' });

      const outside = await rejection(database.query('SELECT pg_sleep(5)'));
      expect(outside.body).toEqual({
        code: 'StatementTimeout',
        message: 'Database statement time limit exceeded',
        retryable: false,
      });
      expect(outside.ms).toBeLessThan(2000);

      const inside = await rejection(
        database.transaction((executor) => executor.query('SELECT pg_sleep(5)')),
      );
      expect(inside.body).toMatchObject({ code: 'StatementTimeout' });

      // Nothing of it keeps running on the server.
      const running = await superuser.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM pg_stat_activity WHERE query = 'SELECT pg_sleep(5)' AND state = 'active'",
      );
      expect(running.rows[0]!.count).toBe('0');
      expect((await database.query<{ one: number }>('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
    });

    it('does not cancel the work of COMMIT: PostgreSQL turns statement_timeout off for it', async () => {
      // One connection, so the session's temporary table and trigger are the transaction's. onedb_api
      // may not create temporary tables (ADR 0008), so the owner of the database creates them in the
      // same session and lets onedb_api add rows.
      const database = make({ DB_POOL_MAX: '1', DB_STATEMENT_TIMEOUT_MS: '300' });
      await database.query(asRole('onedb_owner', 'CREATE TEMP TABLE "slow_commit" ("id" int)'));
      await database.query(
        asRole(
          'onedb_owner',
          "CREATE FUNCTION pg_temp.slow_commit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN PERFORM pg_sleep(2); RETURN NULL; END'",
        ),
      );
      // A deferred trigger runs at COMMIT.
      await database.query(
        asRole(
          'onedb_owner',
          'CREATE CONSTRAINT TRIGGER "slow_commit" AFTER INSERT ON "slow_commit" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pg_temp.slow_commit()',
        ),
      );
      await database.query(
        asRole('onedb_owner', 'GRANT SELECT, INSERT ON "slow_commit" TO onedb_api'),
      );

      // The trigger sleeps two seconds at COMMIT, past the limit of 300 ms, and the write commits.
      await database.transaction((executor) =>
        executor.query('INSERT INTO "slow_commit" VALUES (1)'),
      );
      expect(
        (
          await database.query<{ count: string }>(
            'SELECT count(*)::text AS count FROM "slow_commit"',
          )
        ).rows[0]!.count,
      ).toBe('1');
    });
  });

  describe('a pool without a free connection', () => {
    it('answers 503 DatabaseUnavailable after DB_POOL_ACQUIRE_TIMEOUT_MS, while /health still reaches the database', async () => {
      const database = make({ DB_POOL_MAX: '1', DB_POOL_ACQUIRE_TIMEOUT_MS: '200' });
      const held = gate();
      const started = gate();
      const holding = database.transaction(async () => {
        started.open();
        await held.opened;
      });
      await started.opened;

      const read = await rejection(database.query('SELECT 1'));
      expect(read.body).toEqual({
        code: 'DatabaseUnavailable',
        message: 'Database is unavailable',
        retryable: true,
      });
      expect(read.ms).toBeLessThan(1500);
      expect(
        (await rejection(database.transaction((executor) => executor.query('SELECT 1')))).body,
      ).toMatchObject({ code: 'DatabaseUnavailable' });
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
      expect((await rejection(refused.query('SELECT 1'))).body).toMatchObject({
        code: 'DatabaseUnavailable',
        retryable: true,
      });
      expect(
        (await rejection(refused.transaction((executor) => executor.query('SELECT 1')))).body,
      ).toMatchObject({ code: 'DatabaseUnavailable' });
      await expect(refused.ping()).rejects.toMatchObject({ message: 'Database is unavailable' });

      // A server that accepts the connection and never answers: connecting is bounded too.
      silent = createServer(() => undefined);
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const hanging = make({
        DB_PORT: String((silent.address() as { port: number }).port),
        DB_POOL_ACQUIRE_TIMEOUT_MS: '200',
      });
      const attempt = await rejection(hanging.query('SELECT 1'));
      expect(attempt.body).toMatchObject({ code: 'DatabaseUnavailable' });
      expect(attempt.ms).toBeLessThan(1500);
    });
  });

  /** Another session that holds the validation lock until released; `locked` settles once it has it. */
  function holdLock(): { locked: Promise<void>; release: () => void; done: Promise<void> } {
    const taken = gate();
    const held = gate();
    const done = admin.transaction(async (executor) => {
      await executor.query(validationLock);
      taken.open();
      await held.opened;
    });
    return { locked: taken.opened, release: held.open, done };
  }

  async function waitFor(condition: () => Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 2000;
    while (!(await condition())) {
      if (Date.now() > deadline) throw new Error('timed out waiting for a condition');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  const waitingInPostgres = async () =>
    Number(
      (
        await admin.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM pg_locks WHERE ${LOCK_KEYS} AND NOT granted`,
        )
      ).rows[0]!.count,
    );

  describe('transactions that wait for the validation lock', () => {
    it('wait in the process with at most one connection, and answer 503 LockTimeout within DB_LOCK_TIMEOUT_MS', async () => {
      const database = make({ DB_POOL_MAX: '2', DB_LOCK_TIMEOUT_MS: '600' });
      const holder = holdLock();
      await holder.locked;

      const startedAt = Date.now();
      const writers = Array.from({ length: 4 }, () =>
        database.exclusiveTransaction(validationLock, (executor) => executor.query('SELECT 1')),
      );
      await waitFor(async () => (await waitingInPostgres()) > 0);
      // One writer waits in PostgreSQL; the others wait in the process, so reads still get a connection.
      expect(await waitingInPostgres()).toBe(1);
      expect((await database.query<{ one: number }>('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);

      const outcomes = await Promise.all(writers.map((writer) => rejection(writer)));
      for (const outcome of outcomes) {
        expect(outcome.body).toEqual({
          code: 'LockTimeout',
          message: 'Timed out waiting for the validation lock',
          retryable: true,
        });
      }
      expect(Date.now() - startedAt).toBeLessThan(1500);

      holder.release();
      await holder.done;
      const after = await database.exclusiveTransaction(validationLock, (executor) =>
        executor.query<{ one: number }>('SELECT 1 AS one'),
      );
      expect(after.rows).toEqual([{ one: 1 }]);
    });

    it('bound the wait in the process behind a holder of the same process, such as an audit', async () => {
      const database = make({ DB_LOCK_TIMEOUT_MS: '300' });
      const running = gate();
      const finish = gate();
      const first = database.exclusiveTransaction(validationLock, async () => {
        running.open();
        await finish.opened;
      });
      await running.opened;

      const second = await rejection(
        database.exclusiveTransaction(validationLock, (executor) => executor.query('SELECT 1')),
      );
      expect(second.body).toMatchObject({ code: 'LockTimeout', retryable: true });
      expect(second.ms).toBeLessThan(800);
      finish.open();
      await first;
    });

    it('count the time in the process against the same limit as the wait in PostgreSQL', async () => {
      const database = make({ DB_LOCK_TIMEOUT_MS: '1000' });
      const running = gate();
      const finish = gate();
      // Writer 1 holds the queue and the lock.
      const first = database.exclusiveTransaction(validationLock, async () => {
        running.open();
        await finish.opened;
      });
      await running.opened;
      // Writer 2 queues in the process; another session then queues for the lock in PostgreSQL
      // ahead of it and keeps it.
      const startedAt = Date.now();
      const second = rejection(
        database.exclusiveTransaction(validationLock, (executor) => executor.query('SELECT 1')),
      );
      const other = gate();
      const otherDone = admin.transaction(async (executor) => {
        await executor.query(validationLock);
        await other.opened;
      });
      await waitFor(async () => (await waitingInPostgres()) > 0);
      await new Promise((resolve) => setTimeout(resolve, 500));
      finish.open();
      await first;

      // Writer 2 spent about 500 ms in the process; it gets the rest, not a new second, in PostgreSQL.
      expect((await second).body).toMatchObject({ code: 'LockTimeout' });
      expect(Date.now() - startedAt).toBeLessThan(1400);
      other.open();
      await otherDone;
    });

    it('answer LockTimeout when statement_timeout ends the wait first', async () => {
      const database = make({ DB_LOCK_TIMEOUT_MS: '5000', DB_STATEMENT_TIMEOUT_MS: '200' });
      const holder = holdLock();
      await holder.locked;

      const outcome = await rejection(
        database.exclusiveTransaction(validationLock, (executor) => executor.query('SELECT 1')),
      );
      expect(outcome.body).toMatchObject({ code: 'LockTimeout', retryable: true });
      expect(outcome.ms).toBeLessThan(2000);

      holder.release();
      await holder.done;
    });

    /** Another session that holds advisory lock (184702, key) until released. */
    function holdOtherLock(key: number): {
      locked: Promise<void>;
      release: () => void;
      done: Promise<void>;
    } {
      const taken = gate();
      const held = gate();
      const done = admin.transaction(async (executor) => {
        await executor.query('SELECT pg_advisory_xact_lock(184702, $1)', [key]);
        taken.open();
        await held.opened;
      });
      return { locked: taken.opened, release: held.open, done };
    }

    it('keep the limit for the validation lock only: a later lock wait of the transaction has the usual lock_timeout', async () => {
      const database = make({ DB_POOL_MAX: '1', DB_LOCK_TIMEOUT_MS: '200' });
      const other = holdOtherLock(2);
      await other.locked;
      // Released after twice the limit: the write still gets it.
      setTimeout(other.release, 400);
      const shown = await database.exclusiveTransaction(validationLock, async (executor) => {
        await executor.query('SELECT pg_advisory_xact_lock(184702, 2)');
        return executor.query<{ lock_timeout: string }>('SHOW lock_timeout');
      });
      await other.done;
      expect(shown.rows[0]!.lock_timeout).toBe('0');
      // Nor does the connection keep it.
      expect(
        (await database.query<{ lock_timeout: string }>('SHOW lock_timeout')).rows[0]!.lock_timeout,
      ).toBe('0');
    });

    it('answer another lock that is not free in time with LockTimeout, without naming the validation lock', async () => {
      const database = make();
      const other = holdOtherLock(3);
      await other.locked;
      const outcome = await rejection(
        database.transaction(async (executor) => {
          await executor.query("SET LOCAL lock_timeout = '100ms'");
          await executor.query('SELECT pg_advisory_xact_lock(184702, 3)');
        }),
      );
      other.release();
      await other.done;
      expect(outcome.body).toEqual({
        code: 'LockTimeout',
        message: 'Timed out waiting for a database lock',
        retryable: true,
      });
    });

    it('free the queue for the next caller when a transaction fails', async () => {
      const database = make({ DB_LOCK_TIMEOUT_MS: '2000' });
      await expect(
        database.exclusiveTransaction(validationLock, () =>
          Promise.reject(new ServiceUnavailableException('failed')),
        ),
      ).rejects.toThrow('failed');
      const next = await database.exclusiveTransaction(validationLock, (executor) =>
        executor.query<{ one: number }>('SELECT 1 AS one'),
      );
      expect(next.rows).toEqual([{ one: 1 }]);
    });
  });

  describe('a query whose connection ends while it runs', () => {
    it('answers, keeps the process running, and does not return the dead connection to the pool', async () => {
      const database = make({ DB_POOL_MAX: '1' });
      const running = database.query("SELECT pg_sleep(3), 'bounded-waits-terminate'").then(
        () => 'resolved',
        () => 'rejected',
      );
      await waitFor(
        async () =>
          (
            await superuser.query(
              "SELECT 1 FROM pg_stat_activity WHERE query LIKE '%bounded-waits-terminate%' AND pid <> pg_backend_pid()",
            )
          ).rowCount === 1,
      );
      await superuser.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%bounded-waits-terminate%' AND pid <> pg_backend_pid()",
      );
      expect(await running).toBe('rejected');
      expect((await database.query<{ one: number }>('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
    });

    it('answers a connection reset without an unhandled error', async () => {
      // A proxy between HD and PostgreSQL whose connections can be reset.
      const sockets: Socket[] = [];
      const proxy = createServer((client) => {
        const upstream = connect(Number(process.env.DB_PORT), process.env.DB_HOST);
        sockets.push(client, upstream);
        client.pipe(upstream);
        upstream.pipe(client);
        client.on('error', () => undefined);
        upstream.on('error', () => undefined);
        client.on('close', () => upstream.destroy());
        upstream.on('close', () => client.destroy());
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      try {
        const database = make({
          DB_HOST: '127.0.0.1',
          DB_PORT: String((proxy.address() as { port: number }).port),
        });
        const running = database.query("SELECT pg_sleep(2), 'bounded-waits-reset'").then(
          () => 'resolved',
          () => 'rejected',
        );
        await waitFor(async () => sockets.length >= 2);
        await new Promise((resolve) => setTimeout(resolve, 100));
        for (const socket of sockets) socket.resetAndDestroy();
        expect(await running).toBe('rejected');
        expect((await database.query<{ one: number }>('SELECT 1 AS one')).rows).toEqual([
          { one: 1 },
        ]);
      } finally {
        // The pool keeps its new connection open; close() waits for open connections.
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => proxy.close(resolve));
        // PostgreSQL notices the reset only when it answers: end the backend, so that no session of
        // this test holds a snapshot while the next file runs (#136).
        const lingering =
          "SELECT pid FROM pg_stat_activity WHERE query LIKE '%bounded-waits-reset%' AND pid <> pg_backend_pid()";
        await superuser.query(`SELECT pg_terminate_backend(pid) FROM (${lingering}) AS backends`);
        await waitFor(async () => (await superuser.query(lingering)).rowCount === 0);
      }
    });
  });
});
