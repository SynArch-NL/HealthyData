# HD's role has only the privileges of its statements, and the database owner erases values (#152)

## Summary

The decision of #152 (option A, 2026-11-24) is built and recorded as [ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md). `onedb_api` reads every table, adds rows to every table but `dataTypes`, and deletes rows of `Triples`, and nothing else: it can no longer rewrite a stored value in place, or delete one. HD's inserts no longer update the stored row on a conflict, so they need no `UPDATE`. A value stays stored after its last triple is deleted, as before; [`docs/operations/erasing-values.md`](../operations/erasing-values.md) gives the database owner the statements to erase one that no triple uses, under the validation lock, and a test runs them.

## Changes included

- `sql/OneDB API Role.sql` takes back everything `onedb_api` had on tables and sequences and grants `SELECT, INSERT` on every table, `DELETE` on `Triples`, `USAGE, SELECT` on every sequence, and nothing on `dataTypes` but `SELECT`. The default privileges for tables that `onedb_owner` creates later are `SELECT, INSERT`.
- `sql/OneDB Postgres.sql` takes back from `onedb_api`, when both roles exist, the `UPDATE` and `DELETE` that the role file granted before, and the same in the default privileges. A stack applies the role file only to a new volume, and the schema file as `onedb_owner` on every start, so this is what narrows an existing volume, HD's own and those of the consumers. It is a conversion, to be removed once every database in use has had it.
- `TripleRepository.insertTriple` and `insertTriples`, and `OneDbValueRepository.insertValueList` and `insertValueLists`: `ON CONFLICT DO NOTHING` instead of `DO UPDATE SET <column> = EXCLUDED.<column>`, and a second statement that reads the id of the new or stored row, by the same array parameters for the bulk methods. The comment of the batch write in `TripleService` no longer speaks of an upsert.
- The tests that put a value into the store that HD itself would not write (an infinite float, a date outside 0001 to 9999) update it as `onedb_owner`, through `asRole`, as AGENTS.md now says. The in-memory OneDB of the unit tests no longer refuses a batch that names a triple twice, as `ON CONFLICT DO NOTHING` accepts it, and the unit tests of `TripleRepository` expect the new statements and the second read.
- `scripts/smoke-db-tls.ts` (`npm run smoke:tls`) also checks in the stack that HD's role cannot update a value or delete a row of `valueList`.
- `tests/onedb-roles.e2e-spec.ts` compares the privileges of `onedb_api` per table, columns included, with the expected set; checks that `UPDATE` on `dtString`, `dtIri`, `valueList`, `Triples` and `languageTags` and `DELETE` on `dtString`, `dtIri`, `valueList` and `literalDatatypes` are refused; that the role file and, as `onedb_owner`, the schema file take back the grants of the role file of before; and that a table that `onedb_owner` adds later is `onedb_api`'s to read and add to, not to update.
- `docs/operations/erasing-values.md` (new): find the triples that use a value, delete them through HD, then erase the value as `onedb_owner` under the validation lock; what fails when a triple still uses it, what stays, and what PostgreSQL keeps until `VACUUM` and the backups expire. `tests/erasing-values.e2e-spec.ts` (new) runs its two statements, taken from the document, as `onedb_owner`: the search finds the triple, the erasure is refused with `23503` while the triple exists and erases the value and its row of `valueList` once it is gone, erases an IRI and a language-tagged text in every language, and waits for the validation lock.
- ADR 0008 and its row in the decision index. AGENTS.md ("Rules" and "Storage model"), the README (the Docker stack and `POST /triples/transaction`), `docs/api/api-layer.md`, `docs/operations/pki.md`, the as-built note of the authentication plan and the comments of `docker-compose.yml` describe the role as it now is, and say what happens to a value after its last triple is deleted.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents` and `npm test` against a disposable PostgreSQL 16: the 1,643 tests of the 99 test files pass. `npm run check:mutations`: 14 of 14 mutations rejected.
- Every DB-backed suite runs HD's statements as `onedb_api`, so the writes of the triple and batch routes, the transaction and the fixtures run with the narrower privileges; they pass.
- The new tests fail without their change: with the role file of `main`, four tests of `tests/onedb-roles.e2e-spec.ts` fail (the privileges, the refused `UPDATE`, the role file applied again, and the table added later); with the schema file of `main`, the test of the schema file fails.

## Remarks

- The consumers need no change: none connects to PostgreSQL at runtime or deletes values, and their test tools that probe the role as the superuser use `SELECT`, `INSERT` and `DELETE` on `Triples` only.
- The second statement of the inserts reads in the write's transaction (`READ COMMITTED`), so it sees a row that a concurrent transaction committed meanwhile; the writes hold the validation lock in any case.
