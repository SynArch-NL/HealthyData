-- The role HD connects as (phase 2 of docs/architecture/authentication-implementation-plan.md),
-- with only the privileges of HD's statements on the tables of the schema (ADR 0008): it reads rows,
-- adds rows, and deletes triples. It cannot change a stored row, delete a value, write the datatype
-- catalog "dataTypes" (which the schema file fills), or alter, drop or truncate tables, nor create
-- them in the schema. What PostgreSQL gives PUBLIC, temporary tables and large objects, it keeps
-- (#235). Values are erased by the database owner (docs/operations/erasing-values.md).
--
-- Run as a superuser (the bootstrap user of the image, over the local socket), in the OneDB
-- database, after "OneDB Owner Role.sql". Idempotent: it creates the role when missing, takes back
-- what an earlier version of this file granted, and grants again; the default privileges give it
-- the same rights on tables and sequences that a later schema version creates as onedb_owner.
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

-- Taken back first, so that a database with the wider grants of an earlier version of this file
-- (UPDATE and DELETE on every table) keeps only the ones below. Taking back a privilege of a table
-- also takes back that privilege on its columns.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM onedb_api;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM onedb_api;

-- Reading, and adding values and triples. On a conflict HD leaves the stored row as it is
-- (ON CONFLICT DO NOTHING) and reads its id with a second statement.
GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA public TO onedb_api;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO onedb_api;

-- The catalog of the dt* tables belongs to the schema file (which also revokes it from PUBLIC).
REVOKE INSERT ON TABLE "dataTypes" FROM onedb_api;

-- Deleting triples (POST /triples/transaction). Their values stay.
GRANT DELETE ON TABLE "Triples" TO onedb_api;

-- Tables and sequences that onedb_owner creates later, when it applies a newer schema file.
ALTER DEFAULT PRIVILEGES FOR ROLE onedb_owner IN SCHEMA public
  REVOKE ALL ON TABLES FROM onedb_api;
ALTER DEFAULT PRIVILEGES FOR ROLE onedb_owner IN SCHEMA public
  GRANT SELECT, INSERT ON TABLES TO onedb_api;
ALTER DEFAULT PRIVILEGES FOR ROLE onedb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO onedb_api;

COMMIT;
