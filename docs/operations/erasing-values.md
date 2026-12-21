# Erasing a stored value

HD stores each value once and lets every triple that uses it refer to it ([ADR 0002](../architecture/adr-0002-one-table-per-rdf-term-kind.md)). When the last triple that uses a value is deleted, the value stays: in its `dt*` table, with its row in `valueList`, and a later write of the same value uses both again. HD never deletes a value, and its role `onedb_api` cannot delete or change one. The database owner erases a value with the procedure below ([ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md)).

Who may ask for an erasure, and when data has to go, is for the application that owns the data to decide. This document only says how.

## 1. Connect as the database owner

The procedure runs as `onedb_owner`, the role that applies the schema file; `onedb_api` may not run it. In HD's development stack the `schema` service connects as that role with its client certificate:

```bash
docker compose run --rm --entrypoint psql schema
```

Elsewhere, connect the way the schema file is applied there. The statements below need `psql` 16 or later, for `\bind`.

## 2. Name the value

Set the table that holds the value, by its kind: `dtIri` for an IRI, `dtString` for an `xsd:string`, `dtLangString` for a language-tagged literal, `dtTypedLiteral` for a literal of a datatype without a table of its own, or the table of its datatype, such as `dtDate` ([API layer, "Datatypes and their tables"](../api/api-layer.md#datatypes-and-their-tables)). Then type the value at the prompt, as HD stored it, in the form PostgreSQL accepts for the column; a date-time is stored in UTC without an offset, so give `2026-01-01 08:00:00` or HD's own `2026-01-01T08:00:00Z`, not the `10:00:00+02:00` a client may have sent, which PostgreSQL would read as 10:00:

```text
\set table dtString
\prompt 'Value to erase: ' value
```

`\prompt` takes the value as typed, backslashes and quotes included (`\set` would read `\x48` as `H`), and keeps it out of the history of the shell and of `psql`. The statements pass it with `\bind`, as a parameter, so that PostgreSQL leaves it out of the statement it logs on an error.

For `dtLangString` and `dtTypedLiteral` the statements match the text in every language or datatype. To keep to one, add a condition to the subquery `SELECT "id" FROM :"table" WHERE "value" = $1` of both statements: `AND "languageTagId" = (SELECT "id" FROM "languageTags" WHERE "value" = 'nl')`, or `AND "datatypeId" = (SELECT "id" FROM "literalDatatypes" WHERE "value" = '<datatype IRI>')`.

## 3. Delete the triples through HD

The procedure erases only a value that no triple uses. Find the triples that use it:

```sql
SELECT "Triples"."id"
FROM "Triples"
JOIN "valueList"
  ON "valueList"."id" IN ("Triples"."subjectId", "Triples"."predicateId", "Triples"."objectId")
WHERE "valueList"."dataTypeId" = (SELECT "id" FROM "dataTypes" WHERE "value" = :'table')
  AND "valueList"."valueId" IN (SELECT "id" FROM :"table" WHERE "value" = $1)
ORDER BY "Triples"."id"
\bind :value \g
```

Check each triple it lists, then delete them through HD with `POST /triples/transaction` and their ids in `deleteTripleIds`, first as a dry run ([API layer](../api/api-layer.md#exact-replacement-with-post-triplestransaction)). HD validates the store without them and writes an audit line. A shape that requires such a triple (`sh:minCount`) refuses its deletion alone: insert its replacement in the same request.

## 4. Erase the value

```sql
BEGIN;
-- The validation lock, which every write of HD takes before it writes.
SELECT pg_advisory_xact_lock(184702, 1);
WITH "erased" AS (
  SELECT "id" FROM :"table" WHERE "value" = $1
), "entries" AS (
  DELETE FROM "valueList"
  WHERE "dataTypeId" = (SELECT "id" FROM "dataTypes" WHERE "value" = :'table')
    AND "valueId" IN (SELECT "id" FROM "erased")
  RETURNING "id"
), "values" AS (
  DELETE FROM :"table" WHERE "id" IN (SELECT "id" FROM "erased")
  RETURNING "id"
)
SELECT (SELECT count(*) FROM "values") AS "values", (SELECT count(*) FROM "entries") AS "entries"
\bind :value \g
```

`values` is the number of rows erased from the table, one for most tables and one per language or datatype for `dtLangString` and `dtTypedLiteral`; `entries` is the number of their rows in `valueList`. Check them, then end the transaction at once with `COMMIT;`, or with `ROLLBACK;` to keep the value. With `values` 0, nothing matched: check the table and the form of the value.

- **A triple still uses the value.** The `DELETE` fails with SQLSTATE `23503` on a foreign key of `Triples` and erases nothing. `ROLLBACK;`, delete the triples (step 3) and start again.
- **The lock.** Under the validation lock no write of HD can store the value again, or point a new row of `valueList` at it, between the procedure's reads and its deletes. Until `COMMIT` or `ROLLBACK` whatever of HD takes that lock waits for it, and answers `503` with `code` `LockTimeout` after `DB_LOCK_TIMEOUT_MS`: the writes, the dry runs of `POST /triples/transaction`, and the validations of `POST /validation/dataset` and `/validation/subjects`. The `GET` routes go on.
- **What stays.** The language tag or the datatype IRI of an erased value stays in `languageTags` or `literalDatatypes`, where other values share it. HD keeps nothing of a value that no triple uses between requests, so it needs no restart.

## 5. Afterwards

After the `COMMIT`, refresh the planner statistics of the table, which can hold the value among their sample, and which `onedb_api` can read:

```sql
ANALYZE :"table";
SELECT count(*) AS "rows" FROM :"table";
```

PostgreSQL records no statistics for an empty table and keeps the ones it had. So when `rows` is 0, the superuser removes them, over the local socket (in HD's stack `docker compose exec postgres psql -U onedb -d onedb`), with the table set as in step 2; `onedb_owner` may not:

```sql
DELETE FROM pg_statistic WHERE starelid = quote_ident(:'table')::regclass;
```

The value is then gone for every reader. PostgreSQL removes its bytes from the table's files at the next `VACUUM` of the table (autovacuum runs it), and from the write-ahead log and the backups only when they expire. A value that PostgreSQL could not read in the form of the column (SQLSTATE `22P02`) is in the message of that error, and so in the server log. Erasing it from those is up to whoever runs the database. HD writes no audit line for the procedure; record it where requests for erasure are recorded.

`tests/erasing-values.e2e-spec.ts` runs the statements of this document as `onedb_owner`.
