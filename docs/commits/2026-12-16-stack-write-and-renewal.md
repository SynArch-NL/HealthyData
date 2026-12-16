# CI writes through the API as onedb_api and tests the sidecars' own renewal

## Summary

Issue [#138](https://github.com/SynArch-NL/HealthyData/issues/138). Two things that only a real stack showed had no automated check. HD's write paths ran as the superuser in the tests, so a statement that `onedb_api` may not run passed every check and failed in a stack. And CI renewed certificates only with `step ca renew --force`, outside the sidecar's daemon, so the `after-renew` hook of `scripts/pki/issue-and-renew.sh` ran for the first time 16 hours after a stack started. Both are now checked on every pull request with code, and so are the shell scripts, with ShellCheck.

## Changes included

- `tests/onedb-test-db.ts`: `ensureOneDbTestDatabase` applies the schema and both role files over a connection of its own, as the user of `DB_USER`, and then makes `onedb_api` the current role of every later connection (`PGOPTIONS`). PostgreSQL checks privileges against the current role, so a statement of HD in a DB-backed suite has the rights it has in a stack, with the exception under Remarks. `ensureOneDbTestSchema` checks the guard, the schema and that the application is that role. `asRole` runs a test's own statement as `onedb_owner` (DDL, the schema file, the `TRUNCATE` between tests) or as the user that logged in (`pg_terminate_backend`); four suites use it. `connectAsSuperuser` opens a client of its own for what `onedb_api` cannot see of other sessions (`tests/db/bounded-waits.e2e-spec.ts`).
- `scripts/smoke-tls.ts`: with `HD_WRITE_CHECK=true`, a batch with a shape and data, a best-effort batch, a single write and a transaction (dry run, then commit) with a delete and an insert, each also with data that the stored shape refuses, and a transaction that deletes everything it wrote. It is off by default, because it changes the stack's data.
- `scripts/smoke-renewal.ts` (new, `npm run smoke:renewal`): waits for the renewals by the daemons of `postgres-cert`, `api-cert` and `api-db-cert`, and checks the owner and mode of the files and that the process uses the renewed certificate: PostgreSQL's as served in a new TLS handshake, HD's as served, and its database client certificate as `/health` reports it. The hook's log line must show the renewal, because a sidecar whose daemon stopped restarts and issues a new certificate as well. It also covers the two branches that end a sidecar's run: a pinned fingerprint that is not the CA's, and an expired certificate. It stops before it changes anything when the sidecars' certificates are not short-lived.
- `.github/workflows/ci.yml`, job `tls-smoke`: ShellCheck from the pinned image `koalaman/shellcheck:v0.11.0`, without network access; `HD_WRITE_CHECK` in both smoke tests; the step that recreates HD with `required` also starts the sidecars with `CERT_DURATION=4m`; `npm run smoke:renewal` as the last test. No job, required check, runner or timeout changed.
- `scripts/pki/issue-and-renew.sh`: a comment only. step-cli 0.31.0 overwrites the certificate in place, which keeps its mode and owner; the comment said that it leaves mode `0600` and its own owner.
- `AGENTS.md` (Rules, Commands, "Tests and the database"), `README.md` ("Continuous integration"), `docs/operations/pki.md` ("Testing renewal": the new test, and the shortest lifetime, which is `4m` and not `5m`).

## Verification

- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite (86 files, 1,065 tests). `npm run smoke:tls` with `HD_WRITE_CHECK=true` and `npm run smoke:renewal` pass against the Docker stack.
- A write path with a statement that `onedb_api` may not run (an insert into `dataTypes` with `ON CONFLICT DO NOTHING`, before the `DELETE` of the transaction): two tests of `tests/core-transaction.e2e-spec.ts` fail, while all five pass with the old test bootstrap; against the stack, the smoke test's transactions answer `500` and fail three checks, while it passes without `HD_WRITE_CHECK`.
- Deliberate breaks of `issue-and-renew.sh`, each against the stack:
  - no reload in `after-renew`, or a daemon without `--exec`: PostgreSQL does not serve the renewed certificate;
  - `after-renew` with mode `0600` and owner `0:0`: the owner and mode of all three certificates are wrong, and PostgreSQL cannot read its renewed certificate and keeps serving the old one;
  - a daemon that exits at once, so that the sidecar restarts and issues a new certificate: the hook's log line is missing for all three sidecars;
  - a sidecar that does not exit on an expired certificate: `client-cert` gets no new certificate;
  - a sidecar that ignores the pinned fingerprint: it starts instead of refusing.
- `smoke:renewal` against a stack with certificates of 24 hours stops before its first check and leaves `client-cert` as it was.
- In `tests/db/bounded-waits.e2e-spec.ts`, a statement left running on the server fails the check that nothing keeps running; without the check of the connected database in `ensureOneDbTestDatabase`, `tests/test-database-guard.spec.ts` fails.
- ShellCheck finds nothing in the seven scripts, and fails on an unquoted `$@` (SC2068).

## Remarks

- The issue offered a write in the smoke test or one e2e file that connects as `onedb_api`. Giving every suite the role costs about as much as one such file and covers every write path that any test reaches, also later ones. The smoke test stays small and adds what the suites cannot show: the login with a client certificate and the grants as the stack's init scripts and schema step leave them.
- The suites take the role with `role=onedb_api` at connection start and do not log in as it, because it has no password. `RESET ROLE` returns to it, so a pooled connection cannot stay the superuser after `asRole`. The user that logged in stays the superuser, so a `SET ROLE` in a write path would succeed in the suites and fail in a stack; HD has none.
- `onedb_api` may create temporary tables, as every role may by PostgreSQL's default (`TEMPORARY` to `PUBLIC`), so a write path that did so would pass. Whether it should have that privilege belongs to #152.
- step-ca counts the minute by which it dates a certificate back, so `CERT_DURATION=4m` makes a certificate of five minutes, its default minimum. The daemon renews it 2 minutes and 5 to 20 seconds after issue. A lower minimum in the CA's configuration would make the job about a minute shorter, but the test would then need a CA set up differently from the stack's.
- The values that the smoke test writes stay in the value tables, as after every delete through HD.
- Own review (one reviewer per lens: correctness and reliability, security, tests and documentation; then a separate refutation): eight findings stood and are fixed.
  - Three checks of `tests/db/bounded-waits.e2e-spec.ts` read `pg_stat_activity` as `onedb_api`, which hides other sessions' statements, so one could not fail, one did not wait and one depended on timing. They read it as the superuser now, and their `waitFor` throws when the time is up.
  - `smoke:renewal` took the certificate of a restarted sidecar for a renewal.
  - The smaller ones: the check of the connected database before the schema is applied had no test; `smoke:renewal` replaced `client-cert`'s certificate on a stack with ordinary certificates too; ShellCheck's container had network access; and statements in this note, `README.md`, `docs/operations/pki.md` and `scripts/smoke-tls.ts`.
