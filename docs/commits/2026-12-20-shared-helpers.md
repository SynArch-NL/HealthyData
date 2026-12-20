# Helpers that existed several times are one

## Summary

The same helper had been written again instead of reused, and the copies had started to differ ([#144](https://github.com/SynArch-NL/HealthyData/issues/144)): the watch and reload of the HTTPS listener's certificate and of the database's client certificate, the format of a fingerprint in the logs, a few small definitions, the certificate generator of the tests, the application bootstrap of the e2e suites and other test helpers, and the certificate sidecar of the Docker stack. Each is now defined once.

**One change shows in the logs:** the lines about HD's server certificate and its client certificate for PostgreSQL print a fingerprint as lowercase hex without colons, as the audit lines always have, instead of Node's `AB:CD:…` form. The audit lines do not change. No response, status or setting changes.

## Changes included

- **Certificate reload.** `src/infrastructure/tls/watched-pem-material.ts` (new) holds what `TlsContextService` and `DatabaseService` both did: the content digest of the files (`contentDigest`, `currentDigest`), the load and check of a certificate and its key (`checkCertificatePair`, with the key-mismatch message), and `WatchedPemMaterial`, which watches the files through `watchFiles` and decides whether new content is unchanged, failed to load (remembered, so it is reported once and tried again only when the files change) or loaded.
  - `src/infrastructure/tls/tls-context.service.ts`: its own folder watch, debounce, poll, digest and failed-digest memo are gone; it uses `WatchedPemMaterial` over the listener's files. The debounce (500 ms) and the poll (10 s) are those of `watchFiles`, as they were.
  - `src/infrastructure/db/pg-ssl-options.ts`: `watchedPgSslMaterial` gives `DatabaseService` the same helper over the database's TLS files; `loadPgSslMaterial` uses `checkCertificatePair` and `contentDigest`. The `pg` `ssl` option is still built only here.
  - `src/infrastructure/db/database.service.ts`: `replacePool` asks `WatchedPemMaterial` for the replacement instead of keeping its own digest and memo.
- **Fingerprints in the logs.** `fingerprintForLog` (`src/common/log-text.ts`) turns Node's `fingerprint256` into lowercase hex without colons. The listener's lines, the database's lines and the client certificate of the audit lines (`src/auth/client-certificate.ts`, which had `normalizeFingerprint`) use it. The material keeps Node's form, which the tests compare with openssl's output.
- **Small definitions**, each once, in the layer where it belongs:
  - the write scopes: `WRITE_SCOPES` in `src/config/auth.config.ts`, for `AuditInterceptor` and the OpenAPI security;
  - the characters that could disguise a line: `hasDisguisingCharacter` in `src/common/log-text.ts`, which `ClientAuthenticator` uses for `x-on-behalf-of` instead of a copy of the class;
  - the health types: the ones of `src/domain/health/health-status.ts`, which `DatabaseService` and `TlsContextService` now return;
  - `errorMessage` (`src/common/errors/error-message.ts`) and `isTlsSocket` (`src/common/tls-socket.ts`), for the TLS, database, file-watch and HTTP-error code.
- **Test helpers:**
  - `tests/test-certificates.helper.ts` (new): the openssl calls of the tests, with the variable that a native Windows openssl needs for a subject beyond ASCII, which only `mtls.spec.ts` had. `tls-context.spec.ts`, `mtls.spec.ts`, `pool-rotation.spec.ts`, `pg-ssl-options.spec.ts` and `scripts/smoke-tls.ts` use it. The script imports it from `tests/`: it runs from a checkout (`npm run smoke:tls`), never in the image, and the helper imports nothing of Vitest.
  - `tests/test-app.helper.ts` (new): `startTestApp` and `startTestApps` start HD's application on the test database as the 31 e2e suites that did so themselves did, with options for a body limit, the clients of `AUTH_CLIENTS` and whether requests are sent as the test client.
  - `tests/test-config.helper.ts` (new): `testConfig()` and `TEST_ENV`, the smallest environment `parseEnv` takes, in place of the copies of it in 26 test files; a test that needs authentication passes `AUTH_DISABLED: 'false'` with its clients.
  - `tests/triple-terms.helper.ts` (new): `iri` and `t`, for 22 e2e suites. The builders with another signature (an object term, a base IRI, the legacy style, the validator's terms) stay where they are.
  - `tests/auth/audit-lines.helper.ts` (new): `auditLines` and `rawAuditLines`, the audit lines a spy recorded, for `auth.e2e-spec.ts`, `audit.interceptor.spec.ts`, `pre-parsing-authentication.spec.ts` and `mtls.spec.ts`.
  - `scripts/onedb-core-schema.ts` (new): `assertOneDbCoreSchema`, for `scripts/seed.ts` and `tests/onedb-test-db.ts`. It is in `scripts/` because the seed runs in the build stage of the image, which has no `tests/`. The bootstrap's message is now the seed's: `OneDB schema is not initialized; missing required tables: …`.
  - `tests/source-rules.spec.ts`: a spec file that names the `openssl` command, or creates an application next to the test database's bootstrap, fails it. The log rule of `tests/source-rules.helper.ts` now follows a callback that a function passes on to another, so the warnings of `watchFiles`, which now reach it through `WatchedPemMaterial`, are still seen; a sample checks that. Its list names the new texts of the four lines that changed.
- **Compose.** `docker-compose.yml`: the five certificate sidecars take what they share from the extension fields `x-cert-sidecar` and `x-cert-environment`.
- Documents: `AGENTS.md` (a rule for the two helpers, "Tests and the database", "Authentication and TLS"), the README (the fingerprint in the logs, the files of `scripts/`, "Test bootstrap"), `docs/api/api-layer.md` (the fingerprint in HD's other log lines) and `docs/operations/pki.md` (the anchors of the sidecars).

## Verification

- The full check: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 1,965 tests passed, 112 files; `npm run check:mutations`: 14 of 14 mutations rejected.
- The suites that were changed assert what they asserted before. A replaced copy kept its values: the certificates have the same subjects, extensions and lifetimes, the configurations the same settings (a database name of `test` instead of `onedb` where no test reads it), and each e2e suite sets its own settings before the bootstrap, as before.
- **The checks fail without the change.** With `tests/tls/tls-context.spec.ts` and `tests/core-rules.e2e-spec.ts` of `main` in place, the two new rules of `tests/source-rules.spec.ts` fail and name those files. With `tests/source-rules.helper.ts` of `main`, the log rule fails on the new sample and loses the watch warnings of the listener and the database.
- **Compose.** Both versions of `docker-compose.yml` parsed with a YAML parser that expands merge keys: the services, networks, secrets and volumes are identical; the only new keys are the two extension fields.

## Remarks

- **The fingerprint in the log lines.** Lowercase hex without colons is the form of the audit lines, which `docs/api/api-layer.md` and the README document as a contract and a caller compares with `step certificate fingerprint`; the TLS and database lines were documented nowhere, so changing them changes the fewest documented lines. A log search for `AB:CD:…` in those two kinds of line no longer matches.
- **The memo of a failed replacement.** `DatabaseService` forgot a failed replacement only once a later one had connected or the files were back to the current ones; now, as `TlsContextService` did, once a later one loads. So when files A are served, B fails to load, C loads but cannot connect and the files then go back to B, B is loaded and reported once more, which is what "tried again only when the files change" says.
- **The copies that stay.** The certificate in `tests/test-certificates.helper.ts` is self-signed with `req -x509` as each copy was; `mtls.spec.ts` keeps its CA and leaf extensions, now through `rootCa` and `signedBy`. The test copies of the disguising characters stay, as independent oracles for `log-text.ts`. `scripts/smoke-db-tls.ts`, `smoke-renewal.ts` and `hash-client-secret.ts` keep their own `error instanceof Error` expression: they are standalone tools and do not import `src/common`. The application of `health.e2e-spec.ts`, `route-scopes.spec.ts`, `openapi-security.spec.ts` and `fictitious-datatype.spec.ts` runs without the database and is not the bootstrap of the helper.
