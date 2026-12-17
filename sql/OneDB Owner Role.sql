-- The owner of the OneDB database and of every table in its public schema (phase 2 of
-- docs/architecture/authentication-implementation-plan.md). The schema file is applied as this
-- role, by the migration step of a deployment or a stack; the API never connects as it.
--
-- Run as a superuser (the bootstrap user of the image, over the local socket), in the OneDB
-- database, before "OneDB API Role.sql". Idempotent: it creates the role when missing and hands
-- every table that another role owns to it, so it can run again after the schema file was
-- applied by someone else (the test bootstrap applies it as the bootstrap user).
--
-- The role logs in with a client certificate whose CN is its name (pg_hba method cert), so it has
-- no password. It is no superuser and cannot create databases or roles.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onedb_owner') THEN
    CREATE ROLE onedb_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;

-- The database. Since PostgreSQL 15 the public schema belongs to pg_database_owner, so the owner
-- of the database owns the schema too and may create tables in it.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I OWNER TO onedb_owner', current_database());
END $$;

-- The tables of the public schema, which is all that the schema file creates; the sequence of an
-- identity column follows its table. A view or function that a superuser adds by hand keeps its owner
-- and runs with that owner's rights, while "OneDB API Role.sql" grants onedb_api the rows of a view:
-- do not add one (the storage constraint in AGENTS.md).
DO $$
DECLARE
  relation record;
BEGIN
  FOR relation IN
    SELECT c.oid::regclass AS name
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND pg_get_userbyid(c.relowner) <> 'onedb_owner'
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO onedb_owner', relation.name);
  END LOOP;
END $$;

COMMIT;
