-- Maintenance script for existing PostgreSQL OneDB databases that already contain
-- duplicate typed values, duplicate valueList references or duplicate triples.
-- Run this script before applying the unique and exclusion constraints from "OneDB Postgres.sql"
-- on a populated database.

BEGIN;

DO $$
DECLARE
  dt_table_names text[] := ARRAY[
    'dtShort',
    'dtInt',
    'dtLong',
    'dtDecimal',
    'dtInteger',
    'dtFloat',
    'dtDouble',
    'dtDate',
    'dtTime',
    'dtDateTime',
    'dtString',
    'dtBoolean',
    'dtBinary',
    'dtIri'
    -- dtTypedLiteral and dtLangString are unique within their datatype or language, not by value
    -- alone, and have no databases from before their constraints; they are left out.
  ];
  dt_data_type_ids integer[] := ARRAY[
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14
  ];
  idx integer;
  dt_table_name text;
  dt_data_type_id integer;
BEGIN
  FOR idx IN 1 .. array_length(dt_table_names, 1) LOOP
    dt_table_name := dt_table_names[idx];
    dt_data_type_id := dt_data_type_ids[idx];

    -- A database from before "OneDB Postgres.sql" added a table (dtIri since ADR 0002) has no
    -- duplicates in it either.
    IF to_regclass(format('%I', dt_table_name)) IS NULL THEN
      CONTINUE;
    END IF;

    EXECUTE format(
      'WITH duplicate_map AS (
         SELECT "id" AS duplicate_id,
                MIN("id") OVER (PARTITION BY "value") AS canonical_id
         FROM %I
         WHERE "value" IS NOT NULL
       )
       UPDATE "valueList" AS vl
       SET "valueId" = duplicate_map.canonical_id
       FROM duplicate_map
       WHERE duplicate_map.duplicate_id <> duplicate_map.canonical_id
         AND vl."dataTypeId" = %s
         AND vl."valueId" = duplicate_map.duplicate_id',
      dt_table_name,
      dt_data_type_id
    );

    EXECUTE format(
      'DELETE FROM %I
       WHERE "id" IN (
         SELECT duplicate_id
         FROM (
           SELECT "id" AS duplicate_id,
                  MIN("id") OVER (PARTITION BY "value") AS canonical_id
           FROM %I
           WHERE "value" IS NOT NULL
         ) AS duplicate_map
         WHERE duplicate_id <> canonical_id
       )',
      dt_table_name,
      dt_table_name
    );
  END LOOP;

  WITH duplicate_map AS (
    SELECT "id" AS duplicate_id,
           MIN("id") OVER (PARTITION BY "dataTypeId", "valueId") AS canonical_id
    FROM "valueList"
  )
  UPDATE "Triples" AS t
  SET "subjectId" = duplicate_map.canonical_id
  FROM duplicate_map
  WHERE duplicate_map.duplicate_id <> duplicate_map.canonical_id
    AND t."subjectId" = duplicate_map.duplicate_id;

  WITH duplicate_map AS (
    SELECT "id" AS duplicate_id,
           MIN("id") OVER (PARTITION BY "dataTypeId", "valueId") AS canonical_id
    FROM "valueList"
  )
  UPDATE "Triples" AS t
  SET "predicateId" = duplicate_map.canonical_id
  FROM duplicate_map
  WHERE duplicate_map.duplicate_id <> duplicate_map.canonical_id
    AND t."predicateId" = duplicate_map.duplicate_id;

  WITH duplicate_map AS (
    SELECT "id" AS duplicate_id,
           MIN("id") OVER (PARTITION BY "dataTypeId", "valueId") AS canonical_id
    FROM "valueList"
  )
  UPDATE "Triples" AS t
  SET "objectId" = duplicate_map.canonical_id
  FROM duplicate_map
  WHERE duplicate_map.duplicate_id <> duplicate_map.canonical_id
    AND t."objectId" = duplicate_map.duplicate_id;

  DELETE FROM "valueList"
  WHERE "id" IN (
    SELECT duplicate_id
    FROM (
      SELECT "id" AS duplicate_id,
             MIN("id") OVER (PARTITION BY "dataTypeId", "valueId") AS canonical_id
      FROM "valueList"
    ) AS duplicate_map
    WHERE duplicate_id <> canonical_id
  );

  DELETE FROM "Triples"
  WHERE "id" IN (
    SELECT duplicate_id
    FROM (
      SELECT "id" AS duplicate_id,
             MIN("id") OVER (PARTITION BY "subjectId", "predicateId", "objectId") AS canonical_id
      FROM "Triples"
    ) AS duplicate_map
    WHERE duplicate_id <> canonical_id
  );
END $$;

COMMIT;
