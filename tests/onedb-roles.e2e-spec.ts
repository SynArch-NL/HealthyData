import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pgSslOptions } from '../src/infrastructure/db/pg-ssl-options';
import { parseEnv } from '../src/validation/env.schema';
import { assertDisposableTestConnection, configureOneDbTestEnv, ensureOneDbTestDatabase } from './onedb-test-db';

// Phase 2 of docs/architecture/authentication-implementation-plan.md: HD connects as onedb_api,
// which reads and writes rows and nothing else; onedb_owner owns the database and applies the
// schema. The suite connects as the bootstrap user of the test database (a superuser in CI) and
// takes the roles with SET ROLE, so the roles need no login here.

const sql = (fileName: string): string => readFileSync(join(process.cwd(), 'sql', fileName), 'utf8');
const ROLE_FILES = ['OneDB Owner Role.sql', 'OneDB API Role.sql'];

/** The SQLSTATE of a statement run as `role` inside a transaction that is rolled back, or 'ok'. */
async function attempt(client: Client, role: string, statement: string): Promise<string> {
  await client.query('BEGIN');
  try {
    await client.query(`SET LOCAL ROLE ${role}`);
    await client.query(statement);
    return 'ok';
  } catch (error: unknown) {
    return (error as { code?: string }).code ?? String(error);
  } finally {
    await client.query('ROLLBACK');
  }
}

describe('database roles onedb_owner and onedb_api', () => {
  let client: Client | undefined;

  beforeAll(async () => {
    configureOneDbTestEnv();
    // Fails, like every suite that needs PostgreSQL, when it is unreachable.
    await ensureOneDbTestDatabase();

    client = new Client({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 5432,
      database: process.env.DB_NAME,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      ssl: pgSslOptions(parseEnv(process.env)),
      // Not onedb_api, the role that ensureOneDbTestDatabase gives the application's connections.
      options: '-c role=none',
    });
    await client.connect();
    // This client creates roles and hands the database to onedb_owner: the guard checks its target.
    await assertDisposableTestConnection((statement) => client!.query(statement));
    await client.query(sql('OneDB Postgres.sql'));
  });

  afterAll(async () => {
    await client?.end();
  });

  it('creates both roles and hands the database and every object to onedb_owner, also when run again', async () => {
    for (let run = 0; run < 2; run += 1) {
      for (const file of ROLE_FILES) {
        await client!.query(sql(file));
      }
    }

    const roles = await client!.query<{ rolname: string; rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean; rolcanlogin: boolean; hasPassword: boolean }>(
      `SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin, rolpassword IS NOT NULL AS "hasPassword"
       FROM pg_authid WHERE rolname IN ('onedb_owner', 'onedb_api') ORDER BY rolname`,
    );
    expect(roles.rows).toEqual([
      { rolname: 'onedb_api', rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolcanlogin: true, hasPassword: false },
      { rolname: 'onedb_owner', rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolcanlogin: true, hasPassword: false },
    ]);

    const database = await client!.query<{ owner: string }>('SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = current_database()');
    expect(database.rows[0]?.owner).toBe('onedb_owner');

    const owners = await client!.query<{ owner: string; count: string }>(
      `SELECT pg_get_userbyid(c.relowner) AS owner, count(*) AS count
       FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'S')
       GROUP BY 1`,
    );
    expect(owners.rows.map((row) => row.owner)).toEqual(['onedb_owner']);
  });

  it('hands enums, domains, ranges and composite types to onedb_owner too, should the schema add one', async () => {
    const types = ['roles_e2e_kind', 'roles_e2e_positive', 'roles_e2e_span', 'roles_e2e_pair'];
    try {
      await client!.query(`CREATE TYPE roles_e2e_kind AS ENUM ('a', 'b')`);
      await client!.query('CREATE DOMAIN roles_e2e_positive AS integer CHECK (VALUE > 0)');
      await client!.query('CREATE TYPE roles_e2e_span AS RANGE (subtype = integer)');
      await client!.query('CREATE TYPE roles_e2e_pair AS (a integer, b text)');
      await client!.query(sql('OneDB Owner Role.sql'));

      const owners = await client!.query<{ name: string; owner: string }>(
        `SELECT typname AS name, pg_get_userbyid(typowner) AS owner FROM pg_type
         WHERE typname = ANY($1::text[]) OR typname = 'roles_e2e_span_multirange' ORDER BY typname`,
        [types],
      );
      expect(owners.rows).toEqual([
        { name: 'roles_e2e_kind', owner: 'onedb_owner' },
        { name: 'roles_e2e_pair', owner: 'onedb_owner' },
        { name: 'roles_e2e_positive', owner: 'onedb_owner' },
        { name: 'roles_e2e_span', owner: 'onedb_owner' },
        { name: 'roles_e2e_span_multirange', owner: 'onedb_owner' },
      ]);
    } finally {
      await client!.query('DROP TYPE IF EXISTS roles_e2e_kind, roles_e2e_span, roles_e2e_pair');
      await client!.query('DROP DOMAIN IF EXISTS roles_e2e_positive');
    }
  });

  it('lets onedb_api read and write rows, and nothing else', async () => {
    const insertString = `INSERT INTO "dtString" ("value") VALUES ('roles-e2e') RETURNING "id"`;
    expect(await attempt(client!, 'onedb_api', insertString)).toBe('ok');
    expect(await attempt(client!, 'onedb_api', 'SELECT count(*) FROM "Triples"')).toBe('ok');
    expect(await attempt(client!, 'onedb_api', 'UPDATE "dtString" SET "value" = "value" WHERE false')).toBe('ok');
    expect(await attempt(client!, 'onedb_api', 'DELETE FROM "Triples" WHERE false')).toBe('ok');
    expect(await attempt(client!, 'onedb_api', 'SELECT count(*) FROM "dataTypes"')).toBe('ok');
    expect(await attempt(client!, 'onedb_api', 'SELECT pg_advisory_xact_lock(184702, 1)')).toBe('ok');

    // 42501: insufficient privilege.
    expect(await attempt(client!, 'onedb_api', `INSERT INTO "dataTypes" ("id", "value") VALUES (99, 'roles-e2e')`)).toBe('42501');
    expect(await attempt(client!, 'onedb_api', 'CREATE TABLE roles_e2e (x int)')).toBe('42501');
    expect(await attempt(client!, 'onedb_api', 'CREATE SCHEMA roles_e2e')).toBe('42501');
    expect(await attempt(client!, 'onedb_api', 'ALTER TABLE "Triples" ADD COLUMN roles_e2e int')).toBe('42501');
    expect(await attempt(client!, 'onedb_api', 'TRUNCATE "Triples"')).toBe('42501');
    expect(await attempt(client!, 'onedb_api', 'DROP TABLE "Triples"')).toBe('42501');
    expect(await attempt(client!, 'onedb_api', 'CREATE ROLE roles_e2e')).toBe('42501');
  });

  it('runs the seed fixtures as onedb_api', async () => {
    const fixtures = readdirSync(join(process.cwd(), 'sql', 'fixtures')).filter((file) => file.endsWith('.sql')).sort();
    expect(fixtures.length).toBeGreaterThan(0);
    for (const fixture of fixtures) {
      expect({ fixture, outcome: await attempt(client!, 'onedb_api', readFileSync(join(process.cwd(), 'sql', 'fixtures', fixture), 'utf8')) }).toEqual({ fixture, outcome: 'ok' });
    }
  });

  it('lets onedb_owner apply the schema again, and gives onedb_api the rows of a table it adds', async () => {
    expect(await attempt(client!, 'onedb_owner', sql('OneDB Postgres.sql').replace(/^\s*BEGIN;\s*$/m, '').replace(/^\s*COMMIT;\s*$/m, ''))).toBe('ok');

    await client!.query('BEGIN');
    try {
      await client!.query('SET LOCAL ROLE onedb_owner');
      await client!.query('CREATE TABLE roles_e2e_later (id bigserial PRIMARY KEY, x int)');
      await client!.query('SET LOCAL ROLE onedb_api');
      await expect(client!.query('INSERT INTO roles_e2e_later (x) VALUES (1)')).resolves.toBeDefined();
      await expect(client!.query('DROP TABLE roles_e2e_later')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client!.query('ROLLBACK');
    }
  });

  it('does not let onedb_owner create roles (nor databases: rolcreatedb is false, above)', async () => {
    expect(await attempt(client!, 'onedb_owner', 'CREATE ROLE roles_e2e')).toBe('42501');
  });
});
