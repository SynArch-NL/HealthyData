import { Client } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  assertDisposableTestDatabase,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  ONEDB_TEST_DATABASE,
  resetOneDbTestData,
} from './onedb-test-db';

// The guard of the test bootstrap (#137): the suites refuse a database that is not the test default
// and that TEST_DB_DISPOSABLE does not name, before they connect and before they write.

/** A DatabaseService double that is connected to `databaseName` and records every statement. */
function databaseOn(databaseName: string): { service: DatabaseService; statements: string[] } {
  const statements: string[] = [];
  const query = vi.fn(async (sql: string) => {
    statements.push(sql);
    if (sql.includes('current_database()')) {
      return { rows: [{ databaseName }], rowCount: 1 };
    }
    return {
      rows: [{ tableName: 'dataTypes' }, { tableName: 'valueList' }, { tableName: 'Triples' }],
      rowCount: 3,
    };
  });
  return { service: { query } as unknown as DatabaseService, statements };
}

describe('the test database guard', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('allows the default test database, with or without TEST_DB_DISPOSABLE', () => {
    expect(() => assertDisposableTestDatabase(ONEDB_TEST_DATABASE, {})).not.toThrow();
    expect(() =>
      assertDisposableTestDatabase(ONEDB_TEST_DATABASE, { TEST_DB_DISPOSABLE: 'other' }),
    ).not.toThrow();
  });

  it('refuses any other database and names the guard and its opt-in', () => {
    expect(() => assertDisposableTestDatabase('onedb', {})).toThrow(
      'Test database guard: the test suites empty and re-own the tables of the database they connect to, and they refuse database "onedb". ' +
        'They run against "onedb_schema_test_codex" (DB_NAME unset) or against the database that TEST_DB_DISPOSABLE names (TEST_DB_DISPOSABLE=onedb, only if its contents may be lost).',
    );
  });

  it('allows another database only when TEST_DB_DISPOSABLE names exactly that one', () => {
    expect(() =>
      assertDisposableTestDatabase('onedb_ci', { TEST_DB_DISPOSABLE: 'onedb_ci' }),
    ).not.toThrow();
    expect(() => assertDisposableTestDatabase('onedb', { TEST_DB_DISPOSABLE: 'onedb_ci' })).toThrow(
      'Test database guard',
    );
    expect(() => assertDisposableTestDatabase('onedb', { TEST_DB_DISPOSABLE: 'true' })).toThrow(
      'Test database guard',
    );
    expect(() => assertDisposableTestDatabase('OneDB', { TEST_DB_DISPOSABLE: 'onedb' })).toThrow(
      'Test database guard',
    );
    expect(() => assertDisposableTestDatabase(`${ONEDB_TEST_DATABASE}_keep`, {})).toThrow(
      'Test database guard',
    );
    expect(() => assertDisposableTestDatabase('', { TEST_DB_DISPOSABLE: '' })).toThrow(
      'a connection without a database name',
    );
    expect(() => assertDisposableTestDatabase(undefined, {})).toThrow(
      'a connection without a database name',
    );
  });

  it('stops ensureOneDbTestDatabase before it connects', async () => {
    // A port nothing listens on: a connection attempt would fail with another message.
    vi.stubEnv('DB_HOST', '127.0.0.1');
    vi.stubEnv('DB_PORT', '1');
    vi.stubEnv('DB_NAME', 'onedb');
    vi.stubEnv('DB_SSL_MODE', 'disable');
    vi.stubEnv('TEST_DB_DISPOSABLE', '');

    await expect(ensureOneDbTestDatabase()).rejects.toThrow('Test database guard');
  });

  it('judges the name that the app connects to, which parseEnv trims', async () => {
    vi.stubEnv('DB_HOST', '127.0.0.1');
    vi.stubEnv('DB_PORT', '1');
    vi.stubEnv('DB_NAME', 'x_dev ');
    vi.stubEnv('DB_SSL_MODE', 'disable');
    vi.stubEnv('TEST_DB_DISPOSABLE', 'x_dev ');

    await expect(ensureOneDbTestDatabase()).rejects.toThrow('refuse database "x_dev"');
  });

  it('checks the database a connection is on before it migrates it, whatever DB_NAME says', async () => {
    vi.stubEnv('DB_HOST', '127.0.0.1');
    vi.stubEnv('DB_PORT', '1');
    vi.stubEnv('DB_NAME', ONEDB_TEST_DATABASE);
    vi.stubEnv('DB_USER', 'postgres');
    vi.stubEnv('DB_SSL_MODE', 'disable');
    vi.stubEnv('TEST_DB_DISPOSABLE', '');
    vi.stubEnv('TLS_MODE', 'off');
    vi.stubEnv('AUTH_DISABLED', 'true');
    // A server that has the database by its name, and connects to another one.
    const statements: string[] = [];
    vi.spyOn(Client.prototype, 'connect').mockImplementation(async () => undefined);
    vi.spyOn(Client.prototype, 'end').mockImplementation(async () => undefined);
    vi.spyOn(Client.prototype, 'query').mockImplementation(async (sql: string) => {
      statements.push(sql);
      return { rows: [{ present: 1, databaseName: 'onedb' }], rowCount: 1 };
    });

    await expect(ensureOneDbTestDatabase()).rejects.toThrow('refuse database "onedb"');
    expect(statements).toHaveLength(2);
    expect(statements.at(-1)).toBe('SELECT current_database() AS "databaseName"');
  });

  it('checks the database a connection is on before it empties it or uses its schema, whatever DB_NAME says', async () => {
    vi.stubEnv('DB_NAME', ONEDB_TEST_DATABASE);
    vi.stubEnv('TEST_DB_DISPOSABLE', '');

    const reset = databaseOn('onedb');
    await expect(resetOneDbTestData(reset.service)).rejects.toThrow('refuse database "onedb"');
    expect(reset.statements.some((statement) => statement.includes('TRUNCATE'))).toBe(false);

    const schema = databaseOn('onedb');
    await expect(ensureOneDbTestSchema(schema.service)).rejects.toThrow('refuse database "onedb"');
    expect(schema.statements).toEqual(['SELECT current_database() AS "databaseName"']);
  });

  it('empties the default test database, apart from the datatype catalog', async () => {
    const reset = databaseOn(ONEDB_TEST_DATABASE);
    await resetOneDbTestData(reset.service);
    const [, tables] = /^SET ROLE onedb_owner; TRUNCATE TABLE (.*) RESTART IDENTITY;/.exec(
      reset.statements.at(-1)!,
    )!;
    expect(tables!.split(', ').length).toBeGreaterThan(15);
    expect(tables!.split(', ')).toEqual(
      expect.arrayContaining(['"Triples"', '"valueList"', '"dtShort"', '"languageTags"']),
    );
    expect(tables).not.toContain('dataTypes');
  });
});
