import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { testConfig } from '../test-config.helper';

/** Controls (C0 but line feed and tab, DEL, C1), format characters and separators: never raw in a log line. */
const RAW_DISGUISING = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/u;

/** What PostgreSQL answers for a route parameter that is no bigint: it quotes the caller's value. */
function refusedValue(): Error {
  const error = Object.assign(
    new Error('invalid input syntax for type bigint: "x\u001b[31m\r\n[Nest] forged\u009b2J"'),
    { code: '22P02' },
  );
  return error;
}

/** A failed ROLLBACK whose message has a line break, a bidirectional override and 300 more characters. */
function refusedRollback(): Error {
  return Object.assign(new Error(`rollback refused: x\u202e\r\n[Nest] forged ${'z'.repeat(300)}`), {
    code: '08006',
  });
}

function setup({ rollback }: { rollback?: () => Error } = {}) {
  const service = new DatabaseService(testConfig());
  // query() and transaction() both check a client out of the pool.
  const pool = (service as unknown as { active: { pool: { connect: unknown } } }).active.pool;
  pool.connect = async () => ({
    query: async (sql: string) => {
      if (sql === 'ROLLBACK' && rollback) throw rollback();
      if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
      throw refusedValue();
    },
    release: () => undefined,
    on: () => undefined,
    off: () => undefined,
  });
  const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  return { service, errors };
}

describe('DatabaseService logs a PostgreSQL error without the caller text it quotes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('escapes the quoted value in the stack of a failed query', async () => {
    const { service, errors } = setup();
    await expect(service.query('SELECT 1 WHERE $1::bigint > 0', ['x'])).rejects.toThrow(
      'Database query failed',
    );

    const [line, stack] = errors.mock.calls[0] as [string, string];
    expect(line).toBe('PostgreSQL query failed (SQLSTATE 22P02): SELECT 1 WHERE $1::bigint > 0');
    expect(stack).not.toMatch(RAW_DISGUISING);
    expect(stack.split('\n')[0]).toBe(
      'Error: invalid input syntax for type bigint: "x\\u001b[31m\\u000d\\u000a[Nest] forged\\u009b2J"',
    );
  });

  it('escapes it in the stack of a failed transaction too', async () => {
    const { service, errors } = setup();
    await expect(
      service.transaction(async (executor) => executor.query('SELECT 1')),
    ).rejects.toThrow();

    const stacks = errors.mock.calls.map((call) => String(call[1]));
    expect(stacks.length).toBeGreaterThan(0);
    for (const stack of stacks) {
      expect(stack).not.toMatch(RAW_DISGUISING);
    }
  });

  it('escapes the stack of a failed ROLLBACK and bounds its first line', async () => {
    const { service, errors } = setup({ rollback: refusedRollback });
    await expect(
      service.transaction(async (executor) => executor.query('SELECT 1')),
    ).rejects.toThrow('Database query failed');

    const rollback = errors.mock.calls.find(
      ([line]) => line === 'PostgreSQL rollback failed (SQLSTATE 08006)',
    );
    const stack = String(rollback?.[1]);
    expect(stack).not.toMatch(RAW_DISGUISING);
    // `Error: ` and the message, cut to 256 characters.
    expect(stack.split('\n')[0]).toBe(
      `Error: rollback refused: x\\u202e\\u000d\\u000a[Nest] forged ${'z'.repeat(213)}…[truncated]`,
    );
  });
});
