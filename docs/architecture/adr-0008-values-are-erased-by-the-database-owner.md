# ADR 0008: Values are erased by the database owner, and HD's role has only the privileges of its statements

- Status: accepted (2026-11-24; built 2026-12-18)
- Date: 2026-12-18
- Related: [ADR 0001](adr-0001-authentication-and-authorization.md) (decision 5, the runtime role), [ADR 0002](adr-0002-one-table-per-rdf-term-kind.md), [`docs/operations/erasing-values.md`](../operations/erasing-values.md), `sql/OneDB API Role.sql`, [#152](https://github.com/SynArch-NL/HealthyData/issues/152)

## Context

HD stores each value once, in its `dt*` table with a row in `valueList`, and every triple that uses the value refers to that row (ADR 0002). The only statement of HD that deletes rows deletes triples, so a value stays after its last triple is deleted: a text or a number that was written once could not be removed through HD, and the documents said only that shared values are preserved. A store that holds health data needs a way to erase a value.

The role HD connects as, `onedb_api`, had `SELECT, INSERT, UPDATE, DELETE` on every table but the datatype catalog. HD used `UPDATE` only in upserts that set a column to its own value, and `DELETE` only on `Triples`. With `UPDATE` on the `dt*` tables the role could rewrite a stored value in place, which every triple that uses the value would then read.

## Decision

1. **HD does not erase values.** A value stays stored after its last triple is deleted, and a later write of the same value uses it again. The database owner erases a value that no triple uses, with the statements of [`docs/operations/erasing-values.md`](../operations/erasing-values.md): under the validation lock, which every write of HD takes before it writes, so that no write stores the value again or refers to it while it is erased. A triple that still uses the value makes the statement fail on the foreign key of `Triples`; its triples are deleted through HD first, which validates the result and writes an audit line.
2. **`onedb_api` has only the privileges of HD's statements.** On the tables of the schema it reads every table, adds rows to every table but `dataTypes`, and deletes rows of `Triples`, and nothing else: no `UPDATE`, no `DELETE` of a value or of a row of `valueList` or a lookup table, no `TRUNCATE`, `REFERENCES` or `TRIGGER`. The default privileges for the tables a later schema version creates give it `SELECT` and `INSERT`. HD's inserts of values, of rows of `valueList` and of triples use `ON CONFLICT DO NOTHING` and read the id of a stored row with a second statement, instead of an upsert that updates the stored row.
3. **The schema file takes the wider grants back.** A stack applies `sql/OneDB API Role.sql` only to a new volume, and `sql/OneDB Postgres.sql` as `onedb_owner` on every start, so the schema file revokes from `onedb_api` what the role file granted before this decision, on the tables that `onedb_owner` owns. It is a conversion, removed once every database in use has had it.

Who may ask for an erasure, and when data has to go, is for the application that owns the data.

## Consequences

- The privileges are a test: `tests/onedb-roles.e2e-spec.ts` compares them per table, applies the role file and the schema file to a database with the earlier grants, and checks that `onedb_api` cannot update or delete a value. `npm run smoke:tls` checks in the stack that HD's role cannot change a value or delete a row of `valueList`. `tests/erasing-values.e2e-spec.ts` runs the statements of the erasure procedure as `onedb_owner`.
- A new statement of HD that updates or deletes a row it does not have the privilege for fails in the suite that reaches it, as every suite runs HD's statements as `onedb_api`. It needs a grant in the role file, and a change of this decision.
- Reusing a stored value or triple takes a second statement. It reads in the write's transaction, which runs at `READ COMMITTED`, so it sees a row that another transaction committed after this one began; the writes of HD hold the validation lock in any case.
- While the procedure holds the validation lock, whatever of HD takes that lock waits for it, as it waits for HD's own writes: the writes, the dry runs of `POST /triples/transaction` and the validations of `POST /validation/dataset` and `/validation/subjects`. They answer `503` `LockTimeout` after `DB_LOCK_TIMEOUT_MS`.
- **The narrowing is not undone by an older HD.** An HD from before this decision upserts with `ON CONFLICT DO UPDATE`, for which PostgreSQL checks `UPDATE` when the statement starts, also without a conflict. On a database that has had the conversion every create of such an HD fails with `42501`, answered as a `500`: after a rollback of a deployment, after a revert of this decision, or in a stack whose checkout goes back to an older commit, since neither the older schema file nor a stack grants `UPDATE` again. To run such an HD there, the superuser grants it back first, over the local socket: `GRANT UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO onedb_api; REVOKE UPDATE, DELETE ON TABLE "dataTypes" FROM onedb_api;` (in HD's stack, `docker compose exec postgres psql -U onedb -d onedb`). During a deployment, the old HD fails its creates between the schema step and its replacement by the new one.
- An erasure leaves no line in HD's audit channel, and PostgreSQL keeps the bytes of the row in its files until a `VACUUM`, and in the write-ahead log and the backups until they expire. The procedure passes the value as a parameter, which PostgreSQL leaves out of the statement it logs on an error, and analyzes the table afterwards, so that its planner statistics no longer hold the value; PostgreSQL keeps the statistics of a table that is empty, so the superuser removes those. The rest is for whoever runs the database.
- `onedb_api` can still create temporary tables and large objects, through the privileges that PostgreSQL gives `PUBLIC`; HD uses neither. Taking those back is [#235](https://github.com/SynArch-NL/HealthyData/issues/235).

## Options considered

- **HD erases a value when its last triple is deleted, in the same transaction.** Every deletion would check every value of its triples for other uses, and a value would be gone the moment its last use is, also when it is written again a moment later. Not chosen now; it can follow when a consumer needs it.
- **An operation of HD for it, behind a scope of its own.** A new kind of endpoint and a scope for a task that is rare and belongs with whoever runs the database. Not chosen.
- **Keep the wider grants.** The role could rewrite a stored value, and the tests could not show what HD needs. Not chosen.
