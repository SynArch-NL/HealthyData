# Applying the role files resets the settings of `onedb_api` (#284)

## Summary

PostgreSQL lets every role set defaults for its own sessions (`ALTER ROLE … SET`, for all databases or `IN DATABASE`), and no privilege takes that away. Such a setting is kept in the catalog (`pg_db_role_setting`), outside the tables of the schema, and applies to every later connection of the role. `sql/OneDB API Role.sql` now resets the settings of `onedb_api`, for all databases and for each database of the cluster, so that applying the role files restores the role's defaults. [ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md), decision 4, and `docs/operations/pki.md` say so, with a query that lists the settings of the role, and say why `pg_hba.conf` limits `onedb_api` to the OneDB database.

## Changes included

- `sql/OneDB API Role.sql`, right after the role is created: `ALTER ROLE onedb_api RESET ALL`, and a `DO` block that runs `ALTER ROLE onedb_api IN DATABASE %I RESET ALL` for each database with a row in `pg_db_role_setting` for the role. Neither HD, the schema file, the role files, the seed fixtures, the scripts, the compose file nor the documents set a setting of `onedb_api`, so nothing is applied again after the reset. HD sets what it needs when it connects (`statement_timeout`, `idle_in_transaction_session_timeout`) and per transaction. The header of the file says that it resets the settings, and what happens when a role that is not a superuser applies it (Remarks).
- `tests/onedb-roles.e2e-spec.ts`: as the superuser, the test sets `work_mem` on `onedb_api` for all databases, for the test database and for `template1`, another database of the cluster, applies the role files again, and expects no rows in `pg_db_role_setting` for the role. The settings are reset in `finally`, as the role belongs to the cluster.
- ADR 0008, decision 4: the role file resets the settings of the role, with the query that lists them and the condition for a role that is not a superuser; `TEMPORARY` and the large-object functions are taken back in the OneDB database only, and on the cluster's other databases, such as `postgres`, `PUBLIC` keeps `CONNECT`, `TEMPORARY` and the large-object functions, so the line of `pg_hba.conf` for `onedb_api` names the OneDB database only. The sentence on the large-object `REVOKE` as another role no longer says that the file still succeeds. The consequence on the tests, the status, and the row in the decision index.
- `docs/operations/pki.md`: in "Database roles", that the API role file resets the settings of `onedb_api`, with the query; in "pg_hba.conf on the database host", why the line for `onedb_api` keeps to the OneDB database.

## Verification

- The new test fails without its change: with the role file of `main` it finds the three settings after the role files; without the `DO` block it finds those of the two databases; with the `DO` block limited to the current database it finds that of `template1`. Each time the `finally` left no setting behind.
- Applied as roles that are not superusers, in transactions that were rolled back, against PostgreSQL 16, with the large-object functions granted to `PUBLIC` again as on a managed PostgreSQL: a role with `CREATEROLE` and the `ADMIN` option on `onedb_api`, and membership in `onedb_owner`, applies the file; the settings for all databases and for `template1` go, and a setting that only a superuser may set stays. Without the `ADMIN` option the reset fails with `42501` (`permission denied to alter role`) and the transaction of the file is rolled back; the file of `main` succeeded for that role, with the warnings of the large-object `REVOKE`.
- The query of ADR 0008 and `docs/operations/pki.md` was run against PostgreSQL 16: rows while the settings exist, none after the role files.
- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` against a disposable PostgreSQL 16 (117 files, 2029 tests) and `npm run check:mutations` (16 of 16 mutations rejected) pass.
- The independent review follows on the pull request.

## Remarks

- A stack applies the role files as the bootstrap superuser, on a new volume, and so does the test bootstrap: there the reset runs as the superuser. A role that is not a superuser, such as a managed PostgreSQL's administrator, resets the settings of `onedb_api` only with `CREATEROLE` and the `ADMIN` option on it, which PostgreSQL gives the role that created it; it keeps the settings that only a superuser may set. Without them the role file now fails and changes nothing, where it succeeded before.
- A setting of `onedb_api` that an operator wants is lost when the role files are applied again.
- Not included, as the issue says: taking `CONNECT` on `postgres` and `template1` from `PUBLIC`, which would affect other users of the cluster. Settings for all roles (`ALTER ROLE ALL … SET`, `ALTER DATABASE … SET`) are not settings of `onedb_api` and stay.
