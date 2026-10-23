# Database TLS with verification and client certificates (phase 1b.1, core)

## Summary

Phase 1b.1 of the authentication plan: HD verifies PostgreSQL's certificate and can authenticate to it with a client certificate. `DB_SSL_MODE` (`disable`, `require`, `verify-full`) replaces the boolean `DB_SSL`, which stays as a deprecated alias; the default is `verify-full`. `DB_SSL_CERT` and `DB_SSL_KEY` give HD's client certificate, which HD watches: a renewal moves new work to a new connection pool without a restart and without a failed request. `/health` reports the mode and the expiry of the server and client certificates. This commit holds the code, the tests and the CI setting; the Docker stack, the smoke test and the documentation follow in separate commits.

## Changes included

- **Configuration** (`src/validation/env.schema.ts`, `.env.example`):
  - `DB_SSL_MODE`: `disable`, `require` or `verify-full`. The effective mode is `DB_SSL_MODE` when set; otherwise the deprecated `DB_SSL` (`true` → `require`, `false` → `disable`); otherwise `verify-full`. Empty values count as unset. After parsing, `AppConfig.DB_SSL_MODE` is always the effective mode.
  - `disable` and `require` are refused when `NODE_ENV=production`, also when they come from `DB_SSL` (`Invalid environment configuration: DB_SSL: DB_SSL=true means DB_SSL_MODE=require, …`).
  - `DB_SSL_CA`: PEM content (a `\n` escape counts as a newline) or a file path; required for `verify-full`.
  - `DB_SSL_CERT`, `DB_SSL_KEY`: file paths, both or neither; PEM content is refused because the files are watched. HD presents the certificate with `require` and `verify-full`. `DB_PASSWORD` stays allowed: PostgreSQL uses it with `pg_hba` method `scram-sha-256` and ignores it with `cert`.
  - `DB_SSL_SERVERNAME`: optional DNS name verified instead of `DB_HOST`; node-postgres sets the name from `DB_HOST` itself when that is a DNS name, so the override takes effect only for an IP address. An IP address as value is refused.
  - Startup warnings: `DB_SSL` deprecated (with what it means, or that `DB_SSL_MODE` overrides it); `disable` (no TLS) and `require` (server not verified); a client certificate with `disable`; a `DB_SSL_SERVERNAME` that has no effect.
- **`src/infrastructure/db/pg-ssl-options.ts`** (new), shared by `DatabaseService`, `scripts/seed.ts` and `tests/onedb-test-db.ts`: `resolveDbSslMode`; `loadPgSslMaterial` reads the CA, certificate and key the mode uses and checks them (the CA and certificate parse, the key belongs to the certificate, Node builds a TLS context); `pgSslOptions` maps the mode to the `pg` option (`false`; `{ rejectUnauthorized: false, cert?, key? }`; `{ rejectUnauthorized: true, ca, cert?, key?, servername? }`); `pgSslWatchedFiles` and `pgSslDigest` for the watcher.
- **`src/infrastructure/files/watch-files.ts`** (new): folder events, debounced, plus a periodic check for bind mounts without events; the same approach as the TLS listener's reload.
- **`DatabaseService`** (`src/infrastructure/db/database.service.ts`):
  - Pool rotation: `pg` reads the certificate and key from the pool's options whenever it opens a connection, so a renewed certificate needs a new pool. The service watches the client certificate, key and CA file; on a change it loads them, creates a new pool, runs one probe query on it (15 s timeout), and then sends new work there. The previous pool ends once the queries and transactions running on it are done (counted per pool, because pg-pool serves no waiting request after `end()`). `transaction()` keeps the pool it started on.
  - A replacement that cannot be loaded keeps the current pool and is logged once until the files change again; one that loads but cannot connect keeps the current pool, is logged once and is tried again on every check.
  - `ping()` returns `ssl: { mode, serverCertificateNotAfter, clientCertificateNotAfter }`. The server certificate's expiry is taken from the handshake of each new connection (the most recent one wins); the client certificate's from the files in use.
  - A startup log line names the mode and the client certificate when TLS is on.
- **`/health`** (`src/domain/health/health-status.ts`): `database.ssl` with the three fields (ISO 8601 or `null`).
- **Seed and test bootstrap**: `scripts/seed.ts` and the maintenance client of `tests/onedb-test-db.ts` use `pgSslOptions`, so none of them keeps `rejectUnauthorized: false` by accident. `configureTestAuthEnv` sets `DB_SSL_MODE=disable` unless `DB_SSL_MODE` or `DB_SSL` is set; `scripts/run-integration-tests.ts` likewise. Inside HD's Docker stack the `api` container's own settings apply.
- **CI** (`.github/workflows/ci.yml`): the test job sets `DB_SSL_MODE: disable` instead of `DB_SSL: 'false'`; the service container has no CA.
- **Tests**:
  - `tests/db/pg-ssl-options.spec.ts` (new): precedence of `DB_SSL_MODE` over `DB_SSL` and the default, empty values, the production refusals (also via `DB_SSL`), `DB_SSL_CA` required for `verify-full`, certificate and key together and as paths, `DB_SSL_SERVERNAME`, the warnings; the option mapping per mode (CA as path, as PEM and as a one-line value; client certificate; servername); watched files; loading errors (missing file, foreign key, no certificate).
  - `tests/db/pool-rotation.spec.ts` (new), with a mocked `Pool`: the pool gets CA, certificate and key; the server certificate's expiry from a handshake; a renewal creates a new pool that is probed before it takes new work, a running transaction stays on the old pool, which ends after it; an idle old pool ends at once; unchanged files do nothing; broken files keep the pool and log once; a probe failure keeps the pool and is retried; the watcher notices a renewal by itself; shutdown ends every pool; without TLS nothing is watched.
  - `tests/auth.e2e-spec.ts` and `tests/health.e2e-spec.ts`: `database.ssl` in `/health`.
  - Unit tests that call `parseEnv` with an explicit object add `DB_SSL_MODE: 'disable'` (or a `DB_SSL_CA` where they check warnings), as they add `TLS_MODE: 'off'`; `tests/db/database-attribution.spec.ts` reaches the pool through the current generation. Assertions are otherwise unchanged.

## Verification

- `npm run typecheck`, `npm run build`.
- `npx vitest run tests` against a disposable PostgreSQL 16 container (`DB_SSL_MODE=disable` by the test helper): 45 files, 339 tests pass, `tests/validation/incremental-equivalence.spec.ts` and `tests/dto-validation-metadata.spec.ts` included.

## Remarks

- Breaking for a deployment that set neither `DB_SSL` nor `DB_SSL_MODE`: the default was no TLS and is now `verify-full`, which needs `DB_SSL_CA`, so such an HD stops at startup with `DB_SSL_CA: required …` instead of connecting in plain text. A deployment with `DB_SSL=true` keeps working (as `require`, with a deprecation warning).
- The CA file is watched as well as the client certificate and key; a re-initialised CA moves HD to a new pool the same way.
- `DB_SSL` is removed later in its own pull request, after the consumers have confirmed (coordination rule 4).
