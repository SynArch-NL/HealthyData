-- The owner of the OneDB database and of every object in its public schema (phase 2 of
-- docs/architecture/authentication-implementation-plan.md). The schema file is applied as this
-- role, by the migration step of a deployment or a stack; the API never connects as it.
--
-- Run as a superuser (the bootstrap user of the image, over the local socket), in the OneDB
-- database, before "OneDB API Role.sql". Idempotent: it creates the role when missing and hands
-- every object that another role owns to it, so it can run again after the schema file was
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

-- Tables, views and sequences of the public schema. A sequence that belongs to a table column
-- (serial or identity) follows its table; changing it separately is refused.
DO $$
DECLARE
  relation record;
BEGIN
  FOR relation IN
    SELECT c.oid::regclass AS name, c.relkind
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      AND pg_get_userbyid(c.relowner) <> 'onedb_owner'
      AND NOT (
        c.relkind = 'S'
        AND EXISTS (
          SELECT 1 FROM pg_depend AS d
          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')
        )
      )
  LOOP
    IF relation.relkind = 'S' THEN
      EXECUTE format('ALTER SEQUENCE %s OWNER TO onedb_owner', relation.name);
    ELSIF relation.relkind IN ('v') THEN
      EXECUTE format('ALTER VIEW %s OWNER TO onedb_owner', relation.name);
    ELSIF relation.relkind IN ('m') THEN
      EXECUTE format('ALTER MATERIALIZED VIEW %s OWNER TO onedb_owner', relation.name);
    ELSIF relation.relkind IN ('f') THEN
      EXECUTE format('ALTER FOREIGN TABLE %s OWNER TO onedb_owner', relation.name);
    ELSE
      EXECUTE format('ALTER TABLE %s OWNER TO onedb_owner', relation.name);
    END IF;
  END LOOP;
END $$;

-- Types and domains of the public schema that do not belong to a table (enums, domains, ranges,
-- composite types created on their own), should a schema version add one. Array types follow
-- their element type; the multirange type of a range does not follow its range (PostgreSQL 16)
-- and is handed over itself.
DO $$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT t.oid::regtype AS name, t.typtype
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    LEFT JOIN pg_class AS c ON c.oid = t.typrelid
    WHERE n.nspname = 'public'
      AND t.typtype IN ('e', 'd', 'r', 'm', 'c')
      AND (t.typrelid = 0 OR c.relkind = 'c')
      AND pg_get_userbyid(t.typowner) <> 'onedb_owner'
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO onedb_owner', CASE item.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, item.name);
  END LOOP;
END $$;

-- Functions and procedures of the public schema, should a schema version add one.
DO $$
DECLARE
  routine record;
BEGIN
  FOR routine IN
    SELECT p.oid::regprocedure AS signature, p.prokind
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) <> 'onedb_owner'
  LOOP
    EXECUTE format(
      'ALTER %s %s OWNER TO onedb_owner',
      CASE routine.prokind WHEN 'p' THEN 'PROCEDURE' WHEN 'a' THEN 'AGGREGATE' ELSE 'FUNCTION' END,
      routine.signature
    );
  END LOOP;
END $$;

COMMIT;
