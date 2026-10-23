# Remove the deprecated DB_SSL

## Summary

Phase 1b.1 of the authentication plan replaced the boolean `DB_SSL` with `DB_SSL_MODE` (`disable`, `require`, `verify-full`) and kept `DB_SSL` as a deprecated alias: read only when `DB_SSL_MODE` was unset (`true` → `require`, `false` → `disable`), with a warning at startup. Coordination rule 4 of the plan removes a deprecation in its own pull request once every known consumer has confirmed it no longer uses it. This commit removes `DB_SSL`: the mode is `DB_SSL_MODE` or the default `verify-full`. A non-empty `DB_SSL` now stops HD at startup, also next to `DB_SSL_MODE`, so a forgotten value fails in the log instead of silently changing nothing.

## Changes included

- **Configuration** (`src/validation/env.schema.ts`): `DB_SSL` leaves the schema; `DB_SSL_MODE` defaults to `verify-full` in the schema itself, so the transform that resolved the effective mode is gone. The production refusal names only `DB_SSL_MODE`, and the `DB_SSL_CA` refusal no longer mentions `DB_SSL`. The two deprecation warnings are removed. `DB_SSL` joins `TRIPLE_MUTATION_TOKEN` in `REMOVED_VARIABLES`: a non-empty value is refused in every environment with `Invalid environment configuration: DB_SSL: removed: set DB_SSL_MODE instead (DB_SSL=true was DB_SSL_MODE=require, DB_SSL=false was DB_SSL_MODE=disable; the default is verify-full, with DB_SSL_CA), and unset DB_SSL`, joined with any other issue into one message. An empty value is accepted.
- **Mapping** (`src/infrastructure/db/pg-ssl-options.ts`): `resolveDbSslMode` and `legacyDbSslMode` are removed.
- **Test bootstrap** (`tests/auth/test-client.helper.ts`, `tests/onedb-test-db.ts`, `scripts/run-integration-tests.ts`): `DB_SSL_MODE=disable` is set unless `DB_SSL_MODE` is set; `configureTestAuthEnv` drops a `DB_SSL` left in `.env`, as it does for `TRIPLE_MUTATION_TOKEN`, so a stale value in a developer's `.env` does not break the suites.
- **Tests** (`tests/db/pg-ssl-options.spec.ts`): the precedence cases for `DB_SSL` are replaced by its refusal: `true`, `false` and `yes`, alone and next to `DB_SSL_MODE=verify-full`, in development, test and production, with the exact message; next to another issue both appear in one message; an empty value is accepted, absent from the parsed config, and gives no warning. The warnings test no longer expects the deprecation warnings.
- **Documentation**: `.env.example` (the `DB_SSL` comment removed), `README.md` (the variable row removed, a removal note, the test paragraph), `docs/api/api-layer.md` (the database connection and `/health` paragraphs, a "Removed: `DB_SSL`" paragraph), `docs/operations/pki.md`, `AGENTS.md`, and `docs/architecture/authentication-implementation-plan.md` (the 1b.1 variable row and as-built precedence marked removed on 2026-10-23, coordination rule 4, the consumer steps of 1b.1).

## Verification

- `npm run typecheck`; `tsc -p tsconfig.build.json`; `npx vitest run tests` against a disposable PostgreSQL 16 container: 45 files, 340 tests pass, `tests/validation/incremental-equivalence.spec.ts` and `tests/dto-validation-metadata.spec.ts` included.
- The built app (`node dist/src/main.js`, `TLS_MODE=off`, `AUTH_DISABLED=true`, the disposable database):
  - with `DB_SSL=true` and `DB_SSL_MODE=disable`: exit code 1, logged `Invalid environment configuration: DB_SSL: removed: …`;
  - with `DB_SSL=` (empty) and `DB_SSL_MODE=disable`: starts without a warning about `DB_SSL`; `/health` answers `ok` with `database.ssl.mode` `disable`.

## Remarks

- The known consumers set no `DB_SSL` on their `main` any more (they removed it when they switched `pg_hba` to `cert` after phase 1b.1), and their previews run without it; their confirmation is in the pull request (coordination rule 4). A stack that still passes a non-empty `DB_SSL` to HD will not start HD after this merges; that is the intended signal.
- Breaking only for a deployment that still sets `DB_SSL`; nothing changes for one that sets `DB_SSL_MODE` alone. The OpenAPI document does not change.
