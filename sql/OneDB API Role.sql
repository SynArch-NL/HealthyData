-- The role HD connects as (phase 2 of docs/architecture/authentication-implementation-plan.md):
-- it reads and writes rows, and nothing else. It cannot create, alter or drop tables, cannot
-- truncate them, and only reads the datatype catalog "dataTypes", which the schema file fills.
--
-- Run as a superuser (the bootstrap user of the image, over the local socket), in the OneDB
-- database, after "OneDB Owner Role.sql". Idempotent: it creates the role when missing and grants
-- again; the default privileges give it the same rights on tables and sequences that a later
-- schema version creates as onedb_owner.
--
-- The role logs in with a client certificate whose CN is its name (pg_hba method cert), so it has
-- no password.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onedb_api') THEN
    CREATE ROLE onedb_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO onedb_api', current_database());
END $$;

GRANT USAGE ON SCHEMA public TO onedb_api;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO onedb_api;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO onedb_api;

-- The catalog of the dt* tables belongs to the schema file (which also revokes it from PUBLIC).
REVOKE INSERT, UPDATE, DELETE ON TABLE "dataTypes" FROM onedb_api;

-- Tables and sequences that onedb_owner creates later, when it applies a newer schema file.
ALTER DEFAULT PRIVILEGES FOR ROLE onedb_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO onedb_api;
ALTER DEFAULT PRIVILEGES FOR ROLE onedb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO onedb_api;

COMMIT;
