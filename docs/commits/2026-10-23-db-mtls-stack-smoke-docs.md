# Client certificate for PostgreSQL in the development stack, smoke test and documentation (phase 1b.1)

## Summary

The second part of phase 1b.1. HD's own Docker stack now runs the target configuration: HD verifies PostgreSQL's certificate (`DB_SSL_MODE=verify-full`), presents a client certificate from a new sidecar in its host group, and PostgreSQL authenticates it with `pg_hba` method `cert`, without a password. `npm run smoke:tls` checks the database connection from inside HD's host group and forces a renewal of the client certificate under load, and CI's `tls-smoke` job runs both. The plan, the PKI reference, the API layer document, the README and `AGENTS.md` describe what was built.

## Changes included

- **`docker-compose.yml`**:
  - `api-db-cert` (new): a `smallstep/step-cli` sidecar in HD's host group with `CERT_SUBJECT=onedb` (the role HD connects as until phase 2), `CERT_SANS=onedb.hd-dev.test` (a DNS name a CA policy can allow), `CERT_NAME=db-client`, the same `api_certs` volume as `api-cert`, on `net-ca` only.
  - `api`: `DB_SSL_MODE=verify-full`, `DB_SSL_CA=/certs/root_ca.crt`, `DB_SSL_CERT=/certs/db-client.crt`, `DB_SSL_KEY=/certs/db-client.key`, `DB_PASSWORD` empty, `DB_SSL` removed; it waits for `api-db-cert` to be healthy.
  - `postgres`: `PG_HBA_API_METHOD=cert` for `onedb` on the databases `onedb,postgres`, so `docker compose exec api npm run test:integration` still reaches the maintenance database.
- **`scripts/pki/issue-and-renew.sh`**: the staging folder is `.issue.<CERT_NAME>.*`, and a starting sidecar removes only its own. Before, a second sidecar of the same host group starting at the same moment could remove the first one's staging folder while it was issuing.
- **`scripts/smoke-db-tls.ts`** (new): runs inside HD's host group (`docker compose exec -T api npx tsx scripts/smoke-db-tls.ts`), where PostgreSQL is reachable, with HD's `parseEnv` and `pgSslOptions`. It checks that HD is configured for `verify-full` with a client certificate and no password; that HD's settings connect over TLS as `DB_USER` and that `pg_stat_ssl` shows the certificate's subject; that the same connection without the client certificate is refused (`cert`); that the server certificate is not trusted without the stack's root; that with PostgreSQL's IP address as `DB_HOST` the certificate does not match, and does with `DB_SSL_SERVERNAME=<the DNS name>`; and that a connection without TLS is refused (`hostnossl … reject`).
- **`scripts/smoke-tls.ts`**: `/health` must report `database.ssl.mode` (`HD_DB_SSL_MODE`, default `verify-full`; empty skips the database part) and future expiries of both certificates. `HD_DB_CHECK_COMMAND` runs `smoke-db-tls.ts`; `HD_DB_RENEW_COMMAND` renews the client certificate while four workers keep sending `GET /triples?limit=1` (which reads the database), waits until `/health` reports the renewed certificate, keeps the load on for three more seconds, and requires that no request failed and that requests succeeded after the new pool took over.
- **CI** (`.github/workflows/ci.yml`): the `tls-smoke` job sets `HD_DB_CHECK_COMMAND` and `HD_DB_RENEW_COMMAND`.
- **Documentation**:
  - `docs/architecture/authentication-implementation-plan.md`: 1b.1 marked as built, with an "As built" list of the deviations (precedence and `DB_SSL=false`, `require` presenting the certificate, password next to the certificate, the role `onedb` with an explicit SAN, the watched CA file, the probe before a new pool takes work, `clientCertificateNotAfter`, the database checks in HD's host group, the sidecar's staging folder); the consumer steps of 1b.1 under "What HD expects of a consumer"; the smoke test in "Test and CI".
  - `docs/operations/pki.md`: the third sidecar of HD's host group with a compose example for HD's database connection, `pg_hba` with `cert`, the one-time replacement of `pg_hba.conf` for an existing development volume (written in the old container, then `up`), inspecting the client certificate and `pg_stat_ssl.client_dn`, renewal and monitoring of the client certificate, issuing it on a host, and `onedb` with `onedb.hd-dev.test` in the policy example.
  - `docs/api/api-layer.md`: a "Database connection" paragraph and the `database.ssl` fields of `/health`.
  - `README.md`: the `DB_SSL_*` variables, `/health`, the development server's `DB_SSL_MODE=disable`, the Docker stack (`api-db-cert`, `verify-full`, `cert`), CI and the smoke test's new variables, the test bootstrap's TLS default.
  - `AGENTS.md`: the test default `DB_SSL_MODE=disable` and `DB_SSL_MODE: 'disable'` in explicit `parseEnv` objects; `pg-ssl-options.ts` as the only place that builds a `pg` `ssl` option, and database work only through `query()` and `transaction()`.

## Verification

- `npm run typecheck`, `npm run build`; `npx vitest run tests` against a disposable PostgreSQL 16: 45 files, 339 tests pass.
- HD's stack as a disposable copy (`docker compose -p hd-1b1`, `HD_PUBLISHED_PORT=3093`, `HD_NET_DB_SUBNET=10.231.7.0/24`, a throw-away provisioner password), `docker compose up -d --build --wait`: all services healthy; `api-db-cert` issued `onedb` with SAN `onedb.hd-dev.test`. `npm run smoke:tls` with `HD_RENEW_COMMAND`, `HD_DB_CHECK_COMMAND` and `HD_DB_RENEW_COMMAND` as in CI: every check passes, among them `connection requires a valid client certificate` without the certificate, `IP: … is not in the cert's list` for the IP address, `no encryption` without TLS, and the renewal under load (1037 requests reading the database, 725 of them after the new pool took over, 0 failed; HD logged `New database connections use the renewed TLS files`). `pg_stat_ssl` showed every HD connection on TLS 1.3 with `client_dn` `/CN=onedb`; `pg_hba_file_rules` showed `hostssl {onedb,postgres} {onedb} … cert` and the `hostnossl … reject` lines.
- Inside the stack (`verify-full` and the client certificate through the test bootstrap's shared mapping): `npx vitest run` of `tests/onedb-schema.e2e-spec.ts`, `tests/seed-fixtures.e2e-spec.ts`, `tests/auth.e2e-spec.ts` and `tests/core-transaction.e2e-spec.ts`: 4 files, 24 tests pass, including `/health` with `database.ssl.mode=verify-full`.
- The stack was removed with its volumes afterwards.

## Remarks

- An existing development volume keeps its `pg_hba.conf` with `scram-sha-256`; the new `api` has no password, so the file must be replaced once (`docs/operations/pki.md`). Fresh volumes and CI's disposable stack get `cert` from the init script.
- Consumers build HD with their own compose files (coordination rule 7), so these changes reach no consumer; the plan lists their steps generically.
