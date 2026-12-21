import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pgSslOptions } from '../src/infrastructure/db/pg-ssl-options';
import { parseEnv } from '../src/config/env.schema';
import {
  assertDisposableTestConnection,
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
} from './onedb-test-db';

// Phase 2 of docs/architecture/authentication-implementation-plan.md: HD connects as onedb_api,
// which reads rows, adds rows and deletes triples, and nothing else (ADR 0008); onedb_owner owns
// the database and applies the schema. The suite connects as the bootstrap user of the test
// database (a superuser in CI) and takes the roles with SET ROLE, so the roles need no login here.

const sql = (fileName: string): string =>
  readFileSync(join(process.cwd(), 'sql', fileName), 'utf8');
const ROLE_FILES = ['OneDB Owner Role.sql', 'OneDB API Role.sql'];
/** The files the bootstrap of the suites applies as the superuser, in its order. */
const BOOTSTRAP_FILES = ['OneDB Postgres.sql', ...ROLE_FILES];

const CREATE_TEMP_TABLE = 'CREATE TEMP TABLE roles_e2e_temp (x int)';
const CREATE_LARGE_OBJECT = "SELECT lo_from_bytea(0, '\\x00')";

/**
 * The large-object functions of PostgreSQL 16 that create an object or write to one, which the API
 * role file takes back from PUBLIC (ADR 0008, decision 4).
 */
const LARGE_OBJECT_WRITERS = [
  'lo_creat(integer)',
  'lo_create(oid)',
  'lo_from_bytea(oid,bytea)',
  'lo_put(oid,bigint,bytea)',
  'lowrite(integer,bytea)',
  'lo_truncate(integer,integer)',
  'lo_truncate64(integer,bigint)',
];

/**
 * The other large-object functions of PostgreSQL 16, which open, read, close or remove an object
 * that a role owns or may read: of the large-object functions, the only ones onedb_api may run.
 * lo_import and lo_export read and write files on the server, and PostgreSQL itself keeps them for
 * the superuser.
 */
const LARGE_OBJECT_READERS = [
  'lo_close(integer)',
  'lo_get(oid)',
  'lo_get(oid,bigint,integer)',
  'lo_lseek(integer,integer,integer)',
  'lo_lseek64(integer,bigint,integer)',
  'lo_open(oid,integer)',
  'lo_tell(integer)',
  'lo_tell64(integer)',
  'lo_unlink(oid)',
  'loread(integer,integer)',
].sort();

/** A statement on the current database, whose name is known only at run time. */
const onDatabase = (statement: string): string =>
  `DO $$ BEGIN EXECUTE format('${statement}', current_database()); END $$`;

/**
 * The privileges of onedb_api on each table of the public schema, column privileges included:
 * what the role file grants it.
 */
async function apiPrivileges(client: Client): Promise<Record<string, string>> {
  const result = await client.query<{ table: string; privileges: string }>(
    `SELECT c.relname AS "table",
            concat_ws(',',
              CASE WHEN has_table_privilege('onedb_api', c.oid, 'SELECT') THEN 'SELECT' END,
              CASE WHEN has_table_privilege('onedb_api', c.oid, 'INSERT') THEN 'INSERT' END,
              CASE WHEN has_any_column_privilege('onedb_api', c.oid, 'UPDATE') THEN 'UPDATE' END,
              CASE WHEN has_table_privilege('onedb_api', c.oid, 'DELETE') THEN 'DELETE' END,
              CASE WHEN has_table_privilege('onedb_api', c.oid, 'TRUNCATE') THEN 'TRUNCATE' END,
              CASE WHEN has_table_privilege('onedb_api', c.oid, 'REFERENCES') THEN 'REFERENCES' END,
              CASE WHEN has_table_privilege('onedb_api', c.oid, 'TRIGGER') THEN 'TRIGGER' END
            ) AS "privileges"
     FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
     ORDER BY 1`,
  );
  return Object.fromEntries(result.rows.map((row) => [row.table, row.privileges]));
}

/** What onedb_api may do with each table: read all, add rows but to dataTypes, delete triples. */
function expectedPrivileges(tables: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    tables.map((table) => [
      table,
      table === 'dataTypes'
        ? 'SELECT'
        : table === 'Triples'
          ? 'SELECT,INSERT,DELETE'
          : 'SELECT,INSERT',
    ]),
  );
}

/** The large-object functions of PostgreSQL that onedb_api may run, by their signature. */
async function apiLargeObjectFunctions(client: Client): Promise<string[]> {
  const result = await client.query<{ signature: string }>(
    `SELECT p.oid::regprocedure::text AS signature
     FROM pg_proc AS p
     WHERE p.pronamespace = 'pg_catalog'::regnamespace
       AND (p.proname LIKE 'lo\\_%' OR p.proname IN ('loread', 'lowrite'))
       AND has_function_privilege('onedb_api', p.oid, 'EXECUTE')`,
  );
  return result.rows.map((row) => row.signature).sort();
}

/** The settings of onedb_api, for all databases (0) and per database, by the database's OID. */
async function apiRoleSettings(
  client: Client,
): Promise<{ database: string; settings: string[] }[]> {
  const result = await client.query<{ database: string; settings: string[] }>(
    `SELECT setdatabase::text AS "database", setconfig AS "settings"
     FROM pg_db_role_setting WHERE setrole = 'onedb_api'::regrole
     ORDER BY setdatabase`,
  );
  return result.rows;
}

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

  it('creates both roles and hands the database and every table to onedb_owner, also when run again', async () => {
    for (let run = 0; run < 2; run += 1) {
      for (const file of ROLE_FILES) {
        await client!.query(sql(file));
      }
    }

    const roles = await client!.query<{
      rolname: string;
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolcanlogin: boolean;
      hasPassword: boolean;
    }>(
      `SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin, rolpassword IS NOT NULL AS "hasPassword"
       FROM pg_authid WHERE rolname IN ('onedb_owner', 'onedb_api') ORDER BY rolname`,
    );
    expect(roles.rows).toEqual([
      {
        rolname: 'onedb_api',
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolcanlogin: true,
        hasPassword: false,
      },
      {
        rolname: 'onedb_owner',
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolcanlogin: true,
        hasPassword: false,
      },
    ]);

    const database = await client!.query<{ owner: string }>(
      'SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = current_database()',
    );
    expect(database.rows[0]?.owner).toBe('onedb_owner');

    const owners = await client!.query<{ owner: string; count: string }>(
      `SELECT pg_get_userbyid(c.relowner) AS owner, count(*) AS count
       FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'S')
       GROUP BY 1`,
    );
    expect(owners.rows.map((row) => row.owner)).toEqual(['onedb_owner']);
  });

  it('gives onedb_api SELECT and INSERT on every table but dataTypes, which it only reads, and DELETE on Triples only', async () => {
    const privileges = await apiPrivileges(client!);
    expect(Object.keys(privileges)).toEqual(
      expect.arrayContaining(['dataTypes', 'valueList', 'Triples', 'dtString', 'dtIri']),
    );
    expect(privileges).toEqual(expectedPrivileges(Object.keys(privileges)));
  });

  it('lets onedb_api read rows, add rows and delete triples, and nothing else', async () => {
    const insertString = `INSERT INTO "dtString" ("value") VALUES ('roles-e2e') RETURNING "id"`;
    expect(await attempt(client!, 'onedb_api', insertString)).toBe('ok');
    expect(await attempt(client!, 'onedb_api', 'SELECT count(*) FROM "Triples"')).toBe('ok');
    expect(await attempt(client!, 'onedb_api', 'DELETE FROM "Triples" WHERE false')).toBe('ok');
    expect(await attempt(client!, 'onedb_api', 'SELECT count(*) FROM "dataTypes"')).toBe('ok');
    expect(await attempt(client!, 'onedb_api', 'SELECT pg_advisory_xact_lock(184702, 1)')).toBe(
      'ok',
    );

    // 42501: insufficient privilege. A stored row cannot change, and only a triple can go: a value
    // stays until the database owner erases it (docs/operations/erasing-values.md).
    expect(
      await attempt(
        client!,
        'onedb_api',
        `INSERT INTO "dataTypes" ("id", "value") VALUES (99, 'roles-e2e')`,
      ),
    ).toBe('42501');
    for (const table of ['dtString', 'dtIri', 'valueList', 'Triples', 'languageTags']) {
      expect({
        table,
        update: await attempt(
          client!,
          'onedb_api',
          `UPDATE "${table}" SET "id" = "id" WHERE false`,
        ),
      }).toEqual({ table, update: '42501' });
    }
    for (const table of ['dtString', 'dtIri', 'valueList', 'literalDatatypes']) {
      expect({
        table,
        delete: await attempt(client!, 'onedb_api', `DELETE FROM "${table}" WHERE false`),
      }).toEqual({ table, delete: '42501' });
    }
    expect(await attempt(client!, 'onedb_api', 'CREATE TABLE roles_e2e (x int)')).toBe('42501');
    expect(await attempt(client!, 'onedb_api', 'CREATE SCHEMA roles_e2e')).toBe('42501');
    expect(
      await attempt(client!, 'onedb_api', 'ALTER TABLE "Triples" ADD COLUMN roles_e2e int'),
    ).toBe('42501');
    expect(await attempt(client!, 'onedb_api', 'TRUNCATE "Triples"')).toBe('42501');
    expect(await attempt(client!, 'onedb_api', 'DROP TABLE "Triples"')).toBe('42501');
    expect(await attempt(client!, 'onedb_api', 'CREATE ROLE roles_e2e')).toBe('42501');
  });

  it('takes back the wider grants of an earlier role file when applied again', async () => {
    // What the role file granted before ADR 0008, here and for the tables of a later schema.
    await client!.query(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO onedb_api',
    );
    await client!.query('GRANT UPDATE ("value") ON TABLE "dtString" TO onedb_api');
    await client!.query(
      'ALTER DEFAULT PRIVILEGES FOR ROLE onedb_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO onedb_api',
    );
    expect((await apiPrivileges(client!)).dtString).toBe('SELECT,INSERT,UPDATE,DELETE');

    await client!.query(sql('OneDB API Role.sql'));

    const privileges = await apiPrivileges(client!);
    expect(privileges).toEqual(expectedPrivileges(Object.keys(privileges)));
    await client!.query('BEGIN');
    try {
      await client!.query('SET LOCAL ROLE onedb_owner');
      await client!.query('CREATE TABLE roles_e2e_default (id bigserial PRIMARY KEY, x int)');
      expect((await apiPrivileges(client!)).roles_e2e_default).toBe('SELECT,INSERT');
    } finally {
      await client!.query('ROLLBACK');
    }
  });

  it('takes back those grants when onedb_owner applies the schema file, as a stack does on every start', async () => {
    // A database whose roles came from the role file of before ADR 0008, which a stack applies only
    // to a new volume. Granted as the superuser, which PostgreSQL records as the owner's grant.
    await client!.query(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO onedb_api',
    );
    await client!.query('REVOKE INSERT, UPDATE, DELETE ON TABLE "dataTypes" FROM onedb_api');
    await client!.query(
      'ALTER DEFAULT PRIVILEGES FOR ROLE onedb_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO onedb_api',
    );
    expect((await apiPrivileges(client!)).valueList).toBe('SELECT,INSERT,UPDATE,DELETE');
    await client!.query('BEGIN');
    try {
      // A relation that onedb_owner neither owns nor may use, added by the superuser: the schema
      // file leaves it alone instead of failing on it.
      await client!.query('CREATE VIEW roles_e2e_private AS SELECT 1 AS x');
      await client!.query('REVOKE ALL ON roles_e2e_private FROM PUBLIC');
      await client!.query('SET LOCAL ROLE onedb_owner');
      await client!.query(
        sql('OneDB Postgres.sql')
          .replace(/^\s*BEGIN;\s*$/m, '')
          .replace(/^\s*COMMIT;\s*$/m, ''),
      );
      const privileges = await apiPrivileges(client!);
      expect(privileges).toEqual(expectedPrivileges(Object.keys(privileges)));
      await client!.query('CREATE TABLE roles_e2e_schema (id bigserial PRIMARY KEY, x int)');
      expect((await apiPrivileges(client!)).roles_e2e_schema).toBe('SELECT,INSERT');
    } finally {
      await client!.query('ROLLBACK');
      // The role file grants the database what it had before this test.
      await client!.query(sql('OneDB API Role.sql'));
    }
  });

  it.each([
    {
      database: 'a new database, which the superuser owns until the owner role file runs',
      newDatabase: true,
    },
    {
      database: 'a database created before the change, which onedb_owner owns',
      newDatabase: false,
    },
  ])(
    'keeps onedb_api from creating temporary tables and large objects on $database',
    async ({ newDatabase }) => {
      try {
        if (newDatabase) {
          await client!.query(
            `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I OWNER TO %I', current_database(), session_user); END $$`,
          );
        }
        // What PostgreSQL gives PUBLIC in a new database, and what one from before the change still
        // has.
        await client!.query(onDatabase('GRANT TEMPORARY ON DATABASE %I TO PUBLIC'));
        await client!.query(
          `GRANT EXECUTE ON FUNCTION ${LARGE_OBJECT_WRITERS.join(', ')} TO PUBLIC`,
        );
        expect(await attempt(client!, 'onedb_api', CREATE_TEMP_TABLE)).toBe('ok');
        expect(await attempt(client!, 'onedb_api', CREATE_LARGE_OBJECT)).toBe('ok');
      } finally {
        // As the bootstrap does; also hands the database back to onedb_owner when a step above fails.
        for (const file of BOOTSTRAP_FILES) {
          await client!.query(sql(file));
        }
      }

      // 42501: insufficient privilege.
      expect(await attempt(client!, 'onedb_api', CREATE_TEMP_TABLE)).toBe('42501');
      expect(await attempt(client!, 'onedb_api', CREATE_LARGE_OBJECT)).toBe('42501');
      expect(await apiLargeObjectFunctions(client!)).toEqual(LARGE_OBJECT_READERS);
      // The owner of the database keeps TEMPORARY, as its owner.
      expect(await attempt(client!, 'onedb_owner', CREATE_TEMP_TABLE)).toBe('ok');
    },
  );

  it('resets the settings of onedb_api, for all databases and per database, when the role files are applied again', async () => {
    // A role may set defaults for its own sessions, here set by the superuser: one for all
    // databases, one for this database and one for another database of the cluster. A setting of
    // another role in a database, and one of a database for every role, stay.
    const otherSettings = async () =>
      (
        await client!.query<{ row: string }>(
          `SELECT concat_ws(' ', d.datname, r.rolname, s.setconfig::text) AS "row"
           FROM pg_db_role_setting AS s
           LEFT JOIN pg_database AS d ON d.oid = s.setdatabase
           LEFT JOIN pg_roles AS r ON r.oid = s.setrole
           WHERE s.setrole <> 'onedb_api'::regrole ORDER BY 1`,
        )
      ).rows.map(({ row }) => row);
    try {
      await client!.query("ALTER ROLE onedb_api SET work_mem = '8MB'");
      await client!.query(onDatabase('ALTER ROLE onedb_api IN DATABASE %I SET work_mem = 16384'));
      await client!.query('ALTER ROLE onedb_api IN DATABASE template1 SET work_mem = 32768');
      await client!.query('ALTER ROLE onedb_owner IN DATABASE template1 SET work_mem = 4096');
      await client!.query('ALTER DATABASE template1 SET work_mem = 2048');
      expect(await apiRoleSettings(client!)).toHaveLength(3);
      const others = await otherSettings();
      expect(others).toEqual(
        expect.arrayContaining([
          'template1 onedb_owner {work_mem=4096}',
          'template1 {work_mem=2048}',
        ]),
      );

      for (const file of ROLE_FILES) {
        await client!.query(sql(file));
      }

      expect(await apiRoleSettings(client!)).toEqual([]);
      expect(await otherSettings()).toEqual(others);
    } finally {
      // The roles are the cluster's: their settings are reset also when the test fails, and when a
      // role file fails, which leaves the connection in the file's aborted transaction.
      await client!.query('ROLLBACK');
      await client!.query('ALTER ROLE onedb_api RESET ALL');
      await client!.query(onDatabase('ALTER ROLE onedb_api IN DATABASE %I RESET ALL'));
      await client!.query('ALTER ROLE onedb_api IN DATABASE template1 RESET ALL');
      await client!.query('ALTER ROLE onedb_owner IN DATABASE template1 RESET work_mem');
      await client!.query('ALTER DATABASE template1 RESET work_mem');
    }
  });

  it('removes a password verifier of onedb_api that is not of the standard SCRAM-SHA-256 form, and keeps a standard one, when the role files are applied again', async () => {
    const verifier = async (): Promise<string | null> =>
      (
        await client!.query<{ verifier: string | null }>(
          "SELECT rolpassword AS verifier FROM pg_authid WHERE rolname = 'onedb_api'",
        )
      ).rows[0]?.verifier ?? null;
    const base64 = (bytes: number, byte: number): string =>
      Buffer.alloc(bytes, byte).toString('base64');
    // PostgreSQL keeps a verifier that it is given as it is. These are not of the standard form: a
    // SCRAM-SHA-256 verifier with a salt of 32 bytes instead of the 16 that PostgreSQL and libpq
    // make, one with a character before it, one with an iteration count above the largest that
    // PostgreSQL makes (it reads the count as an int, so this one costs 4,096 iterations to set),
    // and an MD5 verifier, which the pg_hba method scram-sha-256 does not accept.
    const keys = `${base64(32, 2)}:${base64(32, 3)}`;
    const otherVerifiers = [
      `SCRAM-SHA-256$4096:${base64(32, 1)}$${keys}`,
      `$SCRAM-SHA-256$4096:${base64(16, 1)}$${keys}`,
      `SCRAM-SHA-256$4294971392:${base64(16, 1)}$${keys}`,
      `md5${'0123456789abcdef'.repeat(2)}`,
    ];
    try {
      for (const other of otherVerifiers) {
        await client!.query(`ALTER ROLE onedb_api PASSWORD '${other}'`);
        expect(await verifier()).toBe(other);

        for (const file of ROLE_FILES) {
          await client!.query(sql(file));
        }

        expect({ other, after: await verifier() }).toEqual({ other, after: null });
      }

      // A password, from which PostgreSQL makes a verifier of the standard form, with its default
      // iteration count and with a count of one digit and of six.
      for (const iterations of [4096, 7, 600_000]) {
        await client!.query(`SET scram_iterations = ${iterations}`);
        await client!.query("ALTER ROLE onedb_api PASSWORD 'roles-e2e-synthetic'");
        const standard = await verifier();
        expect(standard?.startsWith(`SCRAM-SHA-256$${iterations}:`)).toBe(true);

        for (const file of ROLE_FILES) {
          await client!.query(sql(file));
        }

        expect(await verifier()).toBe(standard);
      }
    } finally {
      // The role is the cluster's: its password goes also when the test fails, and when a role
      // file fails, which leaves the connection in the file's aborted transaction.
      await client!.query('ROLLBACK');
      await client!.query('RESET scram_iterations');
      await client!.query('ALTER ROLE onedb_api PASSWORD NULL');
    }
  });

  it('takes TEMPORARY back when onedb_owner applies the schema file, as a stack does on every start', async () => {
    await client!.query('BEGIN');
    try {
      await client!.query(onDatabase('GRANT TEMPORARY ON DATABASE %I TO PUBLIC'));
      const before = await client!.query<{ temporary: boolean }>(
        "SELECT has_database_privilege('onedb_api', current_database(), 'TEMPORARY') AS temporary",
      );
      expect(before.rows[0]?.temporary).toBe(true);
      await client!.query('SET LOCAL ROLE onedb_owner');
      await client!.query(
        sql('OneDB Postgres.sql')
          .replace(/^\s*BEGIN;\s*$/m, '')
          .replace(/^\s*COMMIT;\s*$/m, ''),
      );
      await client!.query('SET LOCAL ROLE onedb_api');
      // 42501: insufficient privilege.
      await expect(client!.query(CREATE_TEMP_TABLE)).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client!.query('ROLLBACK');
    }
  });

  it('runs the seed fixtures as onedb_api', async () => {
    const fixtures = readdirSync(join(process.cwd(), 'sql', 'fixtures'))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    expect(fixtures.length).toBeGreaterThan(0);
    for (const fixture of fixtures) {
      expect({
        fixture,
        outcome: await attempt(
          client!,
          'onedb_api',
          readFileSync(join(process.cwd(), 'sql', 'fixtures', fixture), 'utf8'),
        ),
      }).toEqual({ fixture, outcome: 'ok' });
    }
  });

  it('lets onedb_owner apply the schema again, and lets onedb_api add rows to a table it adds', async () => {
    expect(
      await attempt(
        client!,
        'onedb_owner',
        sql('OneDB Postgres.sql')
          .replace(/^\s*BEGIN;\s*$/m, '')
          .replace(/^\s*COMMIT;\s*$/m, ''),
      ),
    ).toBe('ok');

    await client!.query('BEGIN');
    try {
      await client!.query('SET LOCAL ROLE onedb_owner');
      await client!.query('CREATE TABLE roles_e2e_later (id bigserial PRIMARY KEY, x int)');
      await client!.query('SET LOCAL ROLE onedb_api');
      await expect(
        client!.query('INSERT INTO roles_e2e_later (x) VALUES (1)'),
      ).resolves.toBeDefined();
      await client!.query('SAVEPOINT update_later');
      await expect(client!.query('UPDATE roles_e2e_later SET x = 2')).rejects.toMatchObject({
        code: '42501',
      });
      await client!.query('ROLLBACK TO SAVEPOINT update_later');
      await expect(client!.query('DROP TABLE roles_e2e_later')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await client!.query('ROLLBACK');
    }
  });

  it('does not let onedb_owner create roles (nor databases: rolcreatedb is false, above)', async () => {
    expect(await attempt(client!, 'onedb_owner', 'CREATE ROLE roles_e2e')).toBe('42501');
  });
});
