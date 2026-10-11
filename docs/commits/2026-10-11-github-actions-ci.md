# GitHub Actions CI

## Summary

The repository had no CI: pull requests showed no checks, and typecheck, build and tests were only run locally by hand. A GitHub Actions workflow now runs the same checks on every pull request and on every push to `main`, including the PostgreSQL-backed e2e suites against a throwaway database.

## Changes included

- `.github/workflows/ci.yml`: one job, `Typecheck, build and test`, on `ubuntu-latest` with a 20-minute timeout.
  - Node 22 (as in the `Dockerfile`) with the npm cache of `actions/setup-node`, then `npm ci`, `npm run typecheck`, `npm run build` and `npx vitest run tests`.
  - A `postgres:16-alpine` service container with a `pg_isready` health check; the steps start only once it is healthy.
  - `DB_HOST`, `DB_PORT`, `DB_NAME` (`onedb_schema_test_codex`), `DB_USER`, `DB_PASSWORD` and `DB_SSL` are set as job env to match the service, since CI has no `.env`. The suites create the database through the `postgres` maintenance database and apply `sql/OneDB Postgres.sql` themselves, so the service needs no `POSTGRES_DB` or init scripts.
  - `permissions: contents: read`; a newer push to the same pull request cancels the run in progress, pushes to `main` are never cancelled.
- `README.md`: the Development section describes the CI workflow.

## Verification

- The workflow ran on the pull request that introduces it; see the PR checks for the run.

## Remarks

- Vitest runs strictly serially (`singleFork`) because all suites share one database, so the job is not split into parallel test jobs.
- Most e2e suites skip themselves when PostgreSQL is unreachable. In CI that would not go unnoticed: `tests/core-transaction.e2e-spec.ts`, `tests/core-incremental.e2e-spec.ts` and `tests/core-incremental-limit.e2e-spec.ts` fail instead of skipping.
- No linter is configured, so CI has no lint step.
