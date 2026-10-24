# Client certificates in HD's stack: certificate policy, hd-dev's certificate, smoke checks and docs (phase 1b.2)

## Summary

The second half of phase 1b.2: HD's development stack asks its callers for client certificates (`TLS_CLIENT_CERT=optional`), its CA issues only the names of the stack under an X.509 policy, and the development client `hd-dev` gets a client certificate from a sidecar in a host group of its own. `npm run smoke:tls` checks client certificates in both modes and the CA's refusal of a name outside its policy; CI runs it under `optional`, recreates HD with `required` and runs it again. The documentation records 1b.2 as built.

## Changes included

- **CA policy** (`scripts/pki/ca-entrypoint.sh`, new): the CA container's entrypoint runs the image's own initialisation (`/entrypoint.sh true`), writes `authority.policy.x509.allow` into `config/ca.json` from `CA_POLICY_ALLOW_CN` and `CA_POLICY_ALLOW_DNS` (comma-separated; an empty list is left out), and starts step-ca. With both lists empty `ca.json` is left as it is, so a policy written by hand on a persistent CA stays.
- **`docker-compose.yml`**:
  - `ca`: `entrypoint: ["/bin/bash", "/pki/ca-entrypoint.sh"]`, `./scripts/pki` mounted read-only, the policy lists of the stack (CN `healthydata.hd-dev.test`, `postgres.hd-dev.test`, `onedb`, `hd-dev`; DNS `healthydata.hd-dev.test`, `api`, `localhost`, `postgres.hd-dev.test`, `postgres`, `onedb.hd-dev.test`, `hd-dev.hd-dev.test`).
  - `api`: `TLS_CLIENT_CERT: ${HD_TLS_CLIENT_CERT:-optional}`, `TLS_CLIENT_CA_FILE: /certs/root_ca.crt`; `hd-dev` in the default `AUTH_CLIENTS` gets `"certificateSubject":"hd-dev"` next to its secret's hash.
  - `client-cert` (new), with the volume `client_certs`: the sidecar of the operator's host group, `CERT_SUBJECT=hd-dev`, `CERT_SANS=hd-dev.hd-dev.test`, `CERT_NAME=hd-dev`, on `net-ca` only.
- **Smoke test** (`scripts/smoke-tls.ts`): new variables `HD_CLIENT_CERT_FILE`, `HD_CLIENT_KEY_FILE`, `HD_CLIENT_CERT_MODE` (default `optional` with a certificate, `off` without) and `HD_CA_POLICY_REFUSAL_COMMAND`. It checks `tls.clientCertificates`; the certificate alone (`200`); under `optional` the certificate with the bearer credential (`200`), a self-signed certificate with the same CN alone (`401`) and with the bearer credential (`200`); under `required` the bearer credential alone (the same `401` as without credentials) and the foreign certificate with the bearer credential (`401`); `/health` without a certificate; and that the CA refuses the command's certificate request with `not allowed`. Under `required` the bearer check of `200` is skipped, and the database renewal under load reads with the client certificate whenever HD asks for one.
- **CI** (`.github/workflows/ci.yml`, job `tls-smoke`): exports `hd-dev`'s certificate and key next to the root, runs the smoke test under `optional` with the policy check (`step ca certificate other-client …` in `client-cert`), recreates `api` with `HD_TLS_CLIENT_CERT=required` (`docker compose up -d --wait api`) and runs it again with the database renewal.
- **Documentation**:
  - `README.md`: the credential and `certificateSubject`, the `TLS_CLIENT_CERT` and `TLS_CLIENT_CA_FILE` rows, copying out and using `hd-dev`'s certificate with `curl`, `HD_TLS_CLIENT_CERT`, the CA's policy and `client-cert` in the stack description, the smoke test's new variables and checks, the CI job.
  - `docs/api/api-layer.md`: a "Client certificates" paragraph (modes, CN matching, bearer next to a certificate, `required`, validity per request and `Connection: close`, refusal reasons, the watched root, the transition), the `401` cases, `tls.clientCertificates`, why the OpenAPI document has no `mutualTLS` scheme.
  - `docs/operations/pki.md`: `ca-entrypoint.sh` in the files table and the CA's compose example, `client-cert` among the host groups, client certificates of HD's callers in a stack (a sidecar per caller, `certificateSubject`, picking up renewals) and on a host, the certificate policy as applied with the lists of HD's stack and the smoke check.
  - `docs/architecture/authentication-implementation-plan.md`: 1b.2 marked as built with an "As built" list (a certificate as the only credential under `required`, bearer next to a certificate, what verified means, one CN, validity per request, refusal reasons, the watched root, OpenAPI, the applied policy, HD's stack, the smoke test), the acceptance criterion met, the consumer steps of 1b.2, the smoke test in "Test and CI", the phase 1 variable row and the OpenAPI note brought up to date.
  - `AGENTS.md`: the authentication and TLS bullets and the `smoke:tls` command; `.env.example`: `TLS_CLIENT_CERT`, `TLS_CLIENT_CA_FILE` and `HD_TLS_CLIENT_CERT`.

## Verification

A disposable copy of the stack from this branch (its own project name, `net-db` on `10.231.7.0/24`, a free published port), started with `docker compose up -d --build --wait`; the root, `hd-dev.crt` and `hd-dev.key` copied out as in the README:

- The CA's log shows the policy (`ca-entrypoint: X.509 policy allows CN [...] and DNS [...]`); all sidecars and HD healthy; `hd-dev.crt` has CN `hd-dev`, SAN `hd-dev.hd-dev.test` and both extended key usages.
- `npm run smoke:tls` under `optional`, with `HD_RENEW_COMMAND`, `HD_DB_CHECK_COMMAND`, `HD_DB_RENEW_COMMAND` and the policy command: all checks pass, including the certificate alone, certificate and bearer, the foreign certificate alone (`401`) and with bearer (`200`), the refusal `dns name "webarchi-app-api" not allowed`, the server certificate's renewal and the database client certificate's renewal under load (1,345 requests, 0 failed).
- HD recreated with `HD_TLS_CLIENT_CERT=required` (startup warning: `the secretHashes of hd-dev are not used; remove them`), `npm run smoke:tls` with `HD_CLIENT_CERT_MODE=required`: all checks pass; the bearer credential alone gets the same `401`; the database renewal under load read with the client certificate (1,412 requests, 0 failed). The audit log shows `certificate-required` for the bearer-only requests and `certificate-not-verified` with `DEPTH_ZERO_SELF_SIGNED_CERT` for the foreign certificate; a write with the certificate and `x-on-behalf-of` logs `"credential":"certificate"`.
- The stack was removed with its volumes afterwards.

## Remarks

- An existing development CA volume gets the policy on the next start of `ca` (the entrypoint runs every time). An existing `api` without a certificate for `hd-dev` keeps working under `optional` with the secret; `docker compose up -d` adds `client-cert`.
- Consumers copy `ca-entrypoint.sh` for their CAs with their own lists, and add a sidecar per caller (plan, "What HD expects of a consumer", 1b.2). Their stacks run HD with `TLS_CLIENT_CERT=off` until they set `optional`; nothing in this commit changes their stacks.
