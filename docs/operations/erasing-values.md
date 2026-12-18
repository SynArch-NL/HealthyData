# Erasing a stored value

HD stores each value once and lets every triple that uses it refer to it ([ADR 0002](../architecture/adr-0002-one-table-per-rdf-term-kind.md)). When the last triple that uses a value is deleted, the value stays: in its `dt*` table, with its row in `valueList`, and a later write of the same value uses both again. HD never deletes a value, and its role `onedb_api` cannot delete or change one. The database owner erases a value with the procedure below ([ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md)).

Who may ask for an erasure, and when data has to go, is for the application that owns the data to decide. This document only says how.

## 1. Delete the triples through HD

The procedure erases only a value that no triple uses. Find the triples that use it as the database owner (step 2 says how to connect), with the table and the value set as in step 3:

```sql
SELECT "Triples"."id"
FROM "Triples"
JOIN "valueList"
  ON "valueList"."id" IN ("Triples"."subjectId", "Triples"."predicateId", "Triples"."objectId")
WHERE "valueList"."dataTypeId" = (SELECT "id" FROM "dataTypes" WHERE "value" = :'table')
  AND "valueList"."valueId" IN (SELECT "id" FROM :"table" WHERE "value" = :'value')
ORDER BY "Triples"."id";
```

Delete them through HD with `POST /triples/transaction` and their ids in `deleteTripleIds`, first as a dry run ([API layer](../api/api-layer.md#exact-replacement-with-post-triplestransaction)). HD validates the store without them and writes an audit line. A shape that requires such a triple (`sh:minCount`) refuses its deletion alone: insert its replacement in the same request.

## 2. Connect as the database owner

The procedure runs as `onedb_owner`, the role that applies the schema file; `onedb_api` may not run it. In HD's development stack the `schema` service connects as that role with its client certificate:

```bash
docker compose run --rm --entrypoint psql schema
```

Elsewhere, connect the way the schema file is applied there. Typing the value at the `psql` prompt keeps it out of the shell's history; with `--rm` the container, and the history of `psql` in it, is removed afterwards.

## 3. Erase the value

Set the table that holds the value, by its kind: `dtIri` for an IRI, `dtString` for an `xsd:string`, `dtLangString` for a language-tagged literal (it erases the text in every language), `dtTypedLiteral` for a literal of a datatype without a table of its own (in every such datatype), or the table of its datatype, such as `dtDate` ([README, "Typed values"](../../README.md#typed-values)). Set the value as HD stored it, in the form PostgreSQL accepts for the column:

```text
\set table dtString
\set value 'the value to erase'
```

Then erase it:

```sql
BEGIN;
-- The validation lock, which every write of HD takes before it writes.
SELECT pg_advisory_xact_lock(184702, 1);
WITH "erased" AS (
  SELECT "id" FROM :"table" WHERE "value" = :'value'
), "entries" AS (
  DELETE FROM "valueList"
  WHERE "dataTypeId" = (SELECT "id" FROM "dataTypes" WHERE "value" = :'table')
    AND "valueId" IN (SELECT "id" FROM "erased")
  RETURNING "id"
), "values" AS (
  DELETE FROM :"table" WHERE "id" IN (SELECT "id" FROM "erased")
  RETURNING "id"
)
SELECT (SELECT count(*) FROM "values") AS "values", (SELECT count(*) FROM "entries") AS "entries";
```

`values` is the number of rows erased from the table, one for most tables and one per language or datatype for `dtLangString` and `dtTypedLiteral`; `entries` is the number of their rows in `valueList`. Check them, then end the transaction at once with `COMMIT;`, or with `ROLLBACK;` to keep the value. With `values` 0, nothing matched: check the table and the form of the value.

- **A triple still uses the value.** The `DELETE` fails with SQLSTATE `23503` on a foreign key of `Triples` and erases nothing. `ROLLBACK;`, delete the triples (step 1) and start again.
- **The lock.** Under the validation lock no write of HD can store the value again, or point a new row of `valueList` at it, between the procedure's reads and its deletes. Until `COMMIT` or `ROLLBACK` HD's writes wait for the lock, and answer `503` with `code` `LockTimeout` after `DB_LOCK_TIMEOUT_MS`. Reads go on.
- **What stays.** The language tag or the datatype IRI of an erased value stays in `languageTags` or `literalDatatypes`, where other values share it. HD keeps nothing of a value that no triple uses between requests, so it needs no restart.

## 4. Afterwards

The value is gone for every reader once the transaction commits. PostgreSQL removes its bytes from the table's files at the next `VACUUM` of the table (autovacuum runs it), and from the write-ahead log and the backups only when they expire: erasing it from those is up to whoever runs the database. HD writes no audit line for the procedure; record it where requests for erasure are recorded.

`tests/erasing-values.e2e-spec.ts` runs the statements of this document as `onedb_owner`.
