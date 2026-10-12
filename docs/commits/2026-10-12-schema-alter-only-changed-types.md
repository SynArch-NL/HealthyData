# Schema: alter a value column only when its type differs

## Summary

`sql/OneDB Postgres.sql` is applied again to existing databases: by the Docker init, by the test bootstrap, and by consuming applications on every start of their stacks. Its thirteen `ALTER TABLE "dt…" ALTER COLUMN "value" TYPE … USING …` statements ran on every application, also when the column had the type already. PostgreSQL then rewrites neither the table nor its indexes (the cast is a no-op), but it drops the planner statistics of the column.

Without statistics for `dtString."value"`, PostgreSQL estimates an equality lookup at a fixed share of the table, about 0.5 %. On a consuming application's test stack with about 100,000 stored strings, the lookup of a stored value (`valueList` joined with `dtString` on the value) then became a hash join over every value of the type: about 25 ms instead of 0.2 ms per lookup. A read of that application made many lookups, took 3 to 6 s instead of 0.5 s, and timed out with 503 until autoanalyze ran again, which on a table that mostly grows can take long.

The statements now run only for a column whose type differs, so a database with the current schema keeps its statistics.

## Changes included

- `sql/OneDB Postgres.sql`: the thirteen statements are one `DO` block, in the style of the constraint block below it. For each `dt*` table it compares `format_type` of the column's type and modifier with the wanted type, and runs the same `ALTER COLUMN … TYPE … USING …` only when they differ. `format_type` gives canonical names with their modifiers, so `numeric(10,2)` differs from `numeric` and `time` equals `time without time zone`.
- `tests/onedb-schema.e2e-spec.ts` (new): applies the schema again to a database that has it:
  - with stored and analysed strings, no `dt*` table gets a new file node, and the statistics of `dtString."value"` are still there; with the earlier schema they were gone;
  - a column of another type (`dtInt` as `bigint`, `dtDecimal` as `numeric(10,2)`) is still converted, and `dtTime` keeps `time without time zone`.
  - It restores the schema and empties the tables afterwards, and skips itself without PostgreSQL, like the other e2e suites.

## Verification

- `npm run typecheck`.
- Against a disposable PostgreSQL 16 (`postgres:16-alpine`, a container used only for this):
  - `npx vitest run tests/onedb-schema.e2e-spec.ts`: both tests pass. With the earlier `sql/OneDB Postgres.sql`, the first test fails on the missing statistics, and the second passes.
  - `npx vitest run` (complete suite): 31 files, 216 tests pass. One earlier run had `tests/triples-api.e2e-spec.ts` time out on its first test after 5.2 s on a loaded machine; it passed alone (0.9 s) and in the next complete run.
- By hand on the same database, the earlier schema left the file nodes of `dtString` and of `ex_dtstring_value` unchanged and removed the row of `pg_stats` for `dtString."value"`; the new schema keeps that row.

## Remarks

- No change to the stored data or the data model; the tables, columns, and constraints stay as they are. A database from an earlier schema is converted as before.
- An application that ran `ANALYZE` after applying the schema to make up for the lost statistics can keep doing so; it is no longer needed for this reason.
