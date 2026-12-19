import { describe, expect, it } from 'vitest';

import { ALL_SCOPES } from '../../src/config/auth.config';
import { type RequestClient, runWithRequestClient } from '../../src/common/request-context';
import {
  attributionParameters,
  DatabaseService,
} from '../../src/infrastructure/db/database.service';
import { parseEnv } from '../../src/config/env.schema';

function setup() {
  const queries: { sql: string; params?: unknown[] }[] = [];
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
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      queries.push({ sql, ...(params ? { params } : {}) });
      return { rows: [], rowCount: 0 };
    },
    release: () => undefined,
    // A pg client is an event emitter; DatabaseService listens for a lost connection.
    on: () => undefined,
    off: () => undefined,
  };
  (
    service as unknown as { active: { pool: { connect: () => Promise<typeof client> } } }
  ).active.pool.connect = async () => client;
  return { service, queries };
}

const client: RequestClient = {
  id: 'ehr-api',
  scopes: new Set(ALL_SCOPES),
  credential: 'bearer',
  onBehalfOf: 'urn:user:42',
};

describe('PostgreSQL attribution', () => {
  it('names the client and the end user in the transaction, right after BEGIN', async () => {
    const { service, queries } = setup();

    await runWithRequestClient(client, () =>
      service.transaction(async (executor) => {
        await executor.query('SELECT 1');
      }),
    );

    expect(queries.map((query) => query.sql)).toEqual([
      'BEGIN',
      "SELECT set_config('hd.client', $1, true), set_config('hd.on_behalf_of', $2, true), set_config('application_name', $3, true)",
      'SELECT 1',
      'COMMIT',
    ]);
    expect(queries[1]!.params).toEqual(['ehr-api', 'urn:user:42', 'hd:ehr-api']);
  });

  it('sets nothing outside a request', async () => {
    const { service, queries } = setup();
    await service.transaction(async () => undefined);
    expect(queries.map((query) => query.sql)).toEqual(['BEGIN', 'COMMIT']);
  });

  it('leaves the end user empty when there is none and keeps application_name within 63 characters', () => {
    const long = 'a'.repeat(64);
    expect(attributionParameters({ id: long, scopes: new Set(), credential: 'bearer' })).toEqual([
      long,
      '',
      `hd:${'a'.repeat(60)}`,
    ]);
    expect(
      attributionParameters({ id: long, scopes: new Set(), credential: 'bearer' })[2],
    ).toHaveLength(63);
  });
});
