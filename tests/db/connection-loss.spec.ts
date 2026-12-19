import { EventEmitter } from 'node:events';

import { BadRequestException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { parseEnv } from '../../src/validation/env.schema';

function setup() {
  const service = new DatabaseService(
    parseEnv({
      DB_HOST: 'test',
      DB_NAME: 'test',
      DB_USER: 'test',
      DB_SSL_MODE: 'disable',
      NODE_ENV: 'test',
      TLS_MODE: 'off',
      AUTH_DISABLED: 'true',
    }),
  );
  const queries: string[] = [];
  let lost = false;
  const client = Object.assign(new EventEmitter(), {
    query: async (sql: string) => {
      queries.push(sql);
      if (lost) throw new Error('Client has encountered a connection error and is not queryable');
      return { rows: [], rowCount: 0 };
    },
    release: vi.fn(),
  });
  const loseConnection = () => {
    lost = true;
    client.emit(
      'error',
      Object.assign(new Error('terminating connection due to administrator command'), {
        code: '57P01',
      }),
    );
    client.emit('error', new Error('Connection terminated unexpectedly'));
  };
  (service as unknown as { active: { pool: { connect: unknown } } }).active.pool.connect =
    async () => client;
  const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  return { service, client, queries, loseConnection, errors };
}

describe('A lost connection of a transaction, with a stand-in client', () => {
  afterEach(() => vi.restoreAllMocks());

  it('answers 503, sends no ROLLBACK, logs once, releases with the error and stops listening', async () => {
    const { service, client, queries, loseConnection, errors } = setup();
    await expect(
      service.transaction(async (executor) => {
        await executor.query('SELECT 1');
        loseConnection();
        return executor.query('SELECT 2');
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(queries).not.toContain('ROLLBACK');
    expect(client.release).toHaveBeenCalledWith(expect.objectContaining({ code: '57P01' }));
    expect(client.listenerCount('error')).toBe(0);
    expect(
      errors.mock.calls
        .filter((call) => String(call[0]).includes('running transaction ended'))
        .map((call) => call[0]),
    ).toEqual(['PostgreSQL connection of a running transaction ended (SQLSTATE 57P01)']);
  });

  // The connection ends while a statement runs: pg rejects it with the FATAL first and emits 'error' after.
  it('answers 503 for a loss during COMMIT, says that the commit is unknown, and logs no failed ROLLBACK', async () => {
    const { service, client, queries, errors } = setup();
    const original = client.query;
    client.query = async (sql: string) => {
      if (sql === 'COMMIT') {
        queries.push(sql);
        queueMicrotask(() => client.emit('error', new Error('Connection terminated unexpectedly')));
        throw Object.assign(new Error('terminating connection due to administrator command'), {
          code: '57P01',
        });
      }
      return original(sql);
    };
    await expect(
      service.transaction(async (executor) => executor.query('SELECT 1')),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    const lines = errors.mock.calls.map((call) => String(call[0]));
    expect(lines).toContain(
      'PostgreSQL transaction failed on a lost connection (SQLSTATE 57P01); whether its COMMIT took effect is unknown',
    );
    expect(lines.some((line) => line.startsWith('PostgreSQL rollback failed'))).toBe(false);
    expect(client.listenerCount('error')).toBe(0);
  });

  it('lets a 4xx of the callback through', async () => {
    const { service, loseConnection } = setup();
    await expect(
      service.transaction(async () => {
        loseConnection();
        throw new BadRequestException('violation');
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stops listening after a healthy transaction', async () => {
    const { service, client } = setup();
    await service.transaction(async (executor) => executor.query('SELECT 1'));
    expect(client.listenerCount('error')).toBe(0);
  });
});
