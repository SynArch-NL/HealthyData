-- The role HD connects as (phase 2 of docs/architecture/authentication-implementation-plan.md),
-- with only the privileges of HD's statements on the tables of the schema (ADR 0008): it reads rows,
-- adds rows, and deletes triples. It cannot change a stored row, delete a value, write the datatype
-- catalog "dataTypes" (which the schema file fills), or alter, drop or truncate tables, nor create
-- them in the schema, nor create temporary tables or large objects: the schema file takes back the
-- TEMPORARY that PostgreSQL gives PUBLIC, and this file the large-object functions that create or
-- write an object (ADR 0008, decision 4); this file also resets the settings of the role, and keeps
-- its password verifier to the standard form. Values are erased by the database owner
-- (docs/operations/erasing-values.md).
--
-- Run as a superuser (the bootstrap user of the image, over the local socket), in the OneDB
-- database, after "OneDB Owner Role.sql". Only a superuser can take the large-object functions back
-- from PUBLIC: run as another role, such as a managed PostgreSQL's administrator that is not one,
-- that REVOKE only warns ("no privileges could be revoked") as long as PUBLIC has them, and
-- onedb_api keeps them; once a superuser has applied this file, it fails (42501). The file resets
-- only settings of onedb_api that exist; such a role can reset one only with CREATEROLE and the
-- ADMIN option on onedb_api, which PostgreSQL gives the role that created it, and then keeps those
-- that only a superuser may set; without them the file fails when onedb_api has a setting, and
-- changes nothing. A role that may not read pg_authid, or not alter onedb_api, leaves the password
-- verifier as it is, with a NOTICE. Idempotent: it creates the role when missing, takes back what
-- an earlier version of this file granted, and grants again; the default privileges give it the
-- same rights on tables and sequences that a later schema version creates as onedb_owner.
--
-- The role logs in with a client certificate whose CN is its name (pg_hba method cert), and then
-- has no password. Where pg_hba.conf asks for scram-sha-256 instead, the operator sets one, before
-- or after this file: a verifier of the standard form stays.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onedb_api') THEN
    CREATE ROLE onedb_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;

-- The role's own settings (ADR 0008, decision 4). Every role may set defaults for its own sessions
-- (ALTER ROLE ... SET, also IN DATABASE), and no privilege takes that away. PostgreSQL keeps them
-- in its catalog (pg_db_role_setting), outside the tables of the schema, and applies them to every
-- later connection of the role. Neither HD nor its files set one, so this file resets them: those
-- for all databases, and those of each database of the cluster that has its own. It resets only
-- what exists, and names each in a NOTICE, so that an operator can set again what has to stay.
DO $$
DECLARE
  setting record;
BEGIN
  FOR setting IN
    SELECT s.setdatabase, d.datname, array_to_string(s.setconfig, ', ') AS config
    FROM pg_db_role_setting AS s
    LEFT JOIN pg_database AS d ON d.oid = s.setdatabase
    WHERE s.setrole = 'onedb_api'::regrole
    ORDER BY s.setdatabase
  LOOP
    IF setting.setdatabase = 0 THEN
      RAISE NOTICE 'resetting the settings of onedb_api for all databases: %', setting.config;
      ALTER ROLE onedb_api RESET ALL;
    ELSIF setting.datname IS NOT NULL THEN
      RAISE NOTICE 'resetting the settings of onedb_api in database %: %', setting.datname,
        setting.config;
      EXECUTE format('ALTER ROLE onedb_api IN DATABASE %I RESET ALL', setting.datname);
    END IF;
  END LOOP;
END $$;

-- The role's password verifier (ADR 0008, decision 4). With the pg_hba method cert the role has no
-- password; where pg_hba.conf asks for scram-sha-256, the operator sets one, and PostgreSQL keeps
-- its verifier in the catalog (pg_authid). Every role may set its own password, also as a verifier
-- it made itself, and no privilege takes that away. This file keeps the verifier to the standard
-- form, which PostgreSQL and libpq make from a password (ALTER ROLE ... PASSWORD, psql's
-- \password): SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>, with a salt of 16 bytes
-- and keys of 32 bytes in base64. It removes any other verifier, with a NOTICE, and the operator
-- sets the password again. An MD5 verifier goes too: the method scram-sha-256 does not accept it,
-- and so does an iteration count above 2147483647, the largest that PostgreSQL makes. The catalog
-- lies outside the tables of the schema and the erasure procedure, so the check keeps the form and
-- the size of the verifier to those of PostgreSQL's own; it does not tell who set a standard one.
-- A role that may not read pg_authid (a superuser and the members of pg_read_all_data may), or not
-- alter onedb_api, leaves the verifier as it is, with a NOTICE.
DO $$
DECLARE
  verifier text;
BEGIN
  SELECT rolpassword INTO verifier FROM pg_authid WHERE rolname = 'onedb_api';
  IF verifier !~ ('^SCRAM-SHA-256[$][1-9][0-9]{0,9}:[A-Za-z0-9+/]{22}=='
                  || '[$][A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$')
     OR (CASE WHEN verifier ~ '^SCRAM-SHA-256[$][0-9]{1,10}:'
           THEN split_part(split_part(verifier, '$', 2), ':', 1)::bigint > 2147483647
           ELSE false END) THEN
    ALTER ROLE onedb_api PASSWORD NULL;
    RAISE NOTICE USING MESSAGE = 'removed the password of onedb_api, whose verifier was not of '
      || 'the standard SCRAM-SHA-256 form: set it again where pg_hba.conf asks for a password';
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE USING MESSAGE = 'the password verifier of onedb_api was not checked or not '
      || 'removed: that needs a role that may read pg_authid and alter onedb_api';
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

-- The large-object functions that create an object or write to one, which PostgreSQL lets PUBLIC
-- run (ADR 0008, decision 4): a large object is kept outside the tables of the schema, where
-- neither HD's reads nor the erasure procedure reach it. Only a superuser may take them back, so
-- this file does it and not the schema file, which a stack applies as onedb_owner. PostgreSQL
-- itself keeps lo_import and lo_export, which read and write files on the server, for the
-- superuser. No role gets them back: HD, the schema file, the fixtures and the erasure procedure
-- use none. Opening, reading and removing an object stay.
REVOKE EXECUTE ON FUNCTION
  pg_catalog.lo_creat(integer),
  pg_catalog.lo_create(oid),
  pg_catalog.lo_from_bytea(oid, bytea),
  pg_catalog.lo_put(oid, bigint, bytea),
  pg_catalog.lowrite(integer, bytea),
  pg_catalog.lo_truncate(integer, integer),
  pg_catalog.lo_truncate64(integer, bigint)
FROM PUBLIC;

COMMIT;
