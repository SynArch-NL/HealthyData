# TLS smoke test of the Docker stack, also in CI (authentication phase 1)

## Summary

`npm run smoke:tls` checks a running stack from the outside, the way a caller sees HD: the certificate chain and host name, no plain HTTP, `/health`, the `401` without and with a wrong credential, `200` with a credential, and a certificate renewal that new connections see while an open connection keeps working. CI runs it in a second job against a disposable copy of HD's development stack, isolated from the other stacks that share the self-hosted runner's Docker. This commit also holds the acceptance test of phase 1 on HD's development stack.

## Changes included

- `scripts/smoke-tls.ts` (new) and `npm run smoke:tls`: `HD_URL`, `HD_CA_FILE`, `HD_SMOKE_CREDENTIAL` (default: the development client), `HD_RENEW_COMMAND` (forced renewal) or `HD_RENEW_WAIT_MS` (wait for the sidecar's own renewal), `HD_RENEW_TIMEOUT_MS`. The renewal check keeps one keep-alive connection busy across the renewal and requires it to stay on its socket and session.
- `docker-compose.yml`: the `net-db` subnet and `API_HOST_CIDR` come from `HD_NET_DB_SUBNET` (default `10.231.1.0/24`), so a second copy of the stack can run on the same machine. `.env.example` and `docs/operations/pki.md` name the variable.
- `.github/workflows/ci.yml`: job `tls-smoke` after `test`: Compose project `hd-ci-<run id>-<attempt>`, a free port for `HD_PUBLISHED_PORT`, `HD_NET_DB_SUBNET=10.231.9.0/24`, a fixed provisioner password for the job's throw-away CA; `docker compose up --build --wait`, the root exported from the CA, `npm run smoke:tls` with a forced renewal of HD's certificate, the stack's log on failure, and `docker compose down -v` always.
- `README.md` (continuous integration, running the smoke test), `AGENTS.md` (commands), `docs/architecture/authentication-implementation-plan.md` (the smoke test as shipped in phase 1; the database checks follow with 1b.1).

## Verification

Acceptance of phase 1 on HD's development stack (`-p hd-phase1`, `HD_PUBLISHED_PORT=3092`, clients `hd-dev`, a read client with `triples:read` and `validation:read`, and a write client with `triples:read`, `triples:write` and `triples:transaction`, through `HD_AUTH_CLIENTS`; the root exported from the CA):

- `curl --cacert root_ca.crt https://localhost:3092/triples` → `401`, `www-authenticate: Bearer`; with the read client `200`; `POST /triples` with the read client `403 triples:write scope required`.
- A shape triple with the write client on `POST /triples`, a best-effort `POST /triples/batch` and a dry run of `POST /triples/transaction` → `403 shapes:write scope required`; `Triples` keeps its row count.
- A batch of 4,000 triples with the write client and `x-on-behalf-of`: the audit line names `acc-writer` and `urn:user:acceptance`; `pg_stat_activity.application_name` was `hd:acc-writer` while it ran.
- `openssl s_client -connect localhost:3092 -CAfile root_ca.crt`: `Verify return code: 0 (ok)`, TLS 1.3, leaf `healthydata.hd-dev.test` from the stack's intermediate.
- Renewal with `CERT_DURATION=10m`: recreating the sidecars issued 10-minute certificates, which HD served at once; the sidecar renewed at 14:07:20 and HD logged `Serving the renewed TLS certificate` and served it to new connections. An `openssl s_client` session opened at 14:01:38 sent `GET /health` every 20 seconds on one TLS session: 26 answers `200`, 18 before and 8 after the renewal. `HD_RENEW_WAIT_MS=720000 npm run smoke:tls` passed all checks over the same renewal, with its keep-alive connection on the same socket throughout. Afterwards the sidecars went back to 24 hours.
- `npm run smoke:tls` with `HD_RENEW_COMMAND="docker compose exec -T api-cert step ca renew --force /certs/tls.crt /certs/tls.key"`: all checks pass, the renewed certificate is served about a second after the command.
- The CI job's steps by hand next to the running stacks: project `hd-ci-local`, a free port, `HD_NET_DB_SUBNET=10.231.9.0/24`: up and healthy in 49 s, `pg_hba.conf` with `10.231.9.0/24`, `npm run smoke:tls` with the forced renewal passes, `docker compose down -v --remove-orphans` leaves no container, volume or network.
- `npm run typecheck`, `npm run build`; `npx vitest run tests` against a disposable PostgreSQL 16 container: 41 files, 282 tests pass.

## Remarks

- `step ca renew --force` by hand does not run the sidecar's after-renew hook, so the renewed file keeps mode `0600`; HD's container reads it as root. The sidecar's own renewals restore `0644`.
- Fastify closes an idle keep-alive connection after 72 seconds; the renewal checks therefore keep their connection busy.
- The CI job builds HD's development image and runs `npm ci` in it, which takes about a minute on the runner.
