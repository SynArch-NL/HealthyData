import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { parseEnv } from '../../src/validation/env.schema';
import { configureOneDbTestEnv, ensureOneDbTestDatabase } from '../onedb-test-db';

describe('A read-only snapshot transaction', () => {
  let database: DatabaseService;

  beforeAll(async () => {
    configureOneDbTestEnv();
    await ensureOneDbTestDatabase();
    database = new DatabaseService(parseEnv(process.env));
  });
  afterAll(async () => {
    await database?.onModuleDestroy();
  });

  it('sees one state of the database in all of its queries, and writes nothing', async () => {
    const seen = await database.transaction(
      async (executor) => {
        const before = (
          await executor.query<{ now: string; xid: string }>(
            "SELECT pg_current_snapshot()::text AS xid, current_setting('transaction_isolation') AS now",
          )
        ).rows[0]!;
        // A transaction of another session that commits in between.
        await database.transaction((other) => other.query('SELECT txid_current()'));
        const after = (
          await executor.query<{ xid: string }>('SELECT pg_current_snapshot()::text AS xid')
        ).rows[0]!;
        const readOnly = (
          await executor.query<{ value: string }>(
            "SELECT current_setting('transaction_read_only') AS value",
          )
        ).rows[0]!.value;
        return { isolation: before.now, same: before.xid === after.xid, readOnly };
      },
      { readOnlySnapshot: true },
    );
    expect(seen).toEqual({ isolation: 'repeatable read', same: true, readOnly: 'on' });

    // SQLSTATE 25006: read_only_sql_transaction.
    await expect(
      database.transaction(
        (executor) => executor.query('CREATE TEMP TABLE "snapshot_probe" (x int)'),
        { readOnlySnapshot: true },
      ),
    ).rejects.toMatchObject({ code: '25006' });
  });
});
