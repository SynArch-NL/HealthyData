import { ServiceUnavailableException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { parseEnv } from '../../src/validation/env.schema';
import { asRole, configureOneDbTestEnv, ensureOneDbTestDatabase } from '../onedb-test-db';

// pg emits 'error' on a checked-out client whose connection ends between two queries. Without a
// listener that event ends the process, together with every request in flight.
describe('A transaction whose PostgreSQL connection ends', () => {
  let database: DatabaseService;
  let admin: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    database = new DatabaseService(parseEnv(process.env));
    admin = new DatabaseService(parseEnv(process.env));
  });
  afterAll(async () => {
    await database?.onModuleDestroy();
    await admin?.onModuleDestroy();
  });

  it('answers 503 while the process keeps running, and the next transaction gets a new connection', async () => {
    const failed = database.transaction(async (executor) => {
      const { rows } = await executor.query<{ pid: number }>('SELECT pg_backend_pid() AS "pid"');
      const pid = rows[0]!.pid;
      // Ended between two queries, as while the SHACL worker validates a write.
      await admin.query(asRole('none', `SELECT pg_terminate_backend(${pid})`));
      for (let attempt = 0; attempt < 100; attempt++) {
        const alive = await admin.query('SELECT 1 FROM pg_stat_activity WHERE "pid" = $1', [pid]);
        if (alive.rowCount === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      return executor.query('SELECT 1');
    });

    await expect(failed).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(failed).rejects.toMatchObject({ message: 'Database connection lost' });

    const next = await database.transaction((executor) =>
      executor.query<{ one: number }>('SELECT 1 AS "one"'),
    );
    expect(next.rows).toEqual([{ one: 1 }]);
  });
});
