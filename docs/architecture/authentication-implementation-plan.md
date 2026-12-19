# Authentication, authorization and transport security: implementation plan

Implements [ADR 0001](adr-0001-authentication-and-authorization.md). The plan is written so that each phase can be picked up as a pull request without further design work: every phase lists its configuration, code, tests, documentation, order of work and acceptance criteria. Phase 0 is a precondition for everything else; phase 1 and 2 are independent of each other; phase 1b builds on 0 and 1; phase 3 builds on 1b and is optional, chosen per environment.

Throughout the plan, HD, PostgreSQL and the consuming application API are treated as **three processes that may run on three different hosts**. The test and preview stacks run everything in Docker on one machine, but **as if on separate hosts**: every process and its certificate sidecar form a "host group" with its own Docker network per hop, trust is obtained from the CA over the network and never through a shared volume, and the only things a host group shares with another are a network connection and the CA fingerprint. The configuration of a stack and of a real multi-host deployment is therefore the same text with different host names and address ranges; see "Stacks as if on separate hosts" under the rollout section.

## Summary of the decisions

The [decision index](README.md) is the entry point; ADR 0001 records the decisions, and this table summarizes the choices for the plan.

| Decision | Choice |
| --- | --- |
| Transport to HD | TLS mandatory; HD terminates TLS itself (no plain-HTTP listener in production) |
| Transport HD → PostgreSQL | TLS with `verify-full`; client certificate authentication (`cert`) once the CA exists, no database password |
| Service identity, phase 1 | `Authorization: Bearer <clientId>.<secret>` with hashed secrets and scopes |
| Service identity, phase 1b | mTLS: a client certificate whose CN is the client id; bearer and certificate are two credential types of one `AUTH_CLIENTS` entry |
| Certificate authority | step-ca, one CA per environment, 24-hour leaf certificates with automatic renewal; `openssl` only for the throw-away test database |
| Service identity, phase 3 (optional) | an access token from the environment's identity provider, accepted only together with the client certificate of the same client; `off` by default, chosen per environment; the certificate method of 1b stays the fallback |
| Hardware-bound keys (TPM) | not now; the extension point when a concrete device scenario arrives |
| Not chosen | service mesh, SPIFFE/SPIRE, CRL/OCSP, an identity provider as a requirement, access tokens without a client certificate |

## Phase 0: PKI and trust (precondition)

Everything after this phase needs certificates, so the CA and the way certificates reach the processes come first. This phase changes no HD code; it adds the CA to HD's own Docker stack and documents the pattern the consumers and the production deployment follow.

### Design

- **One CA per environment** (development stack, test stack, preview, production), run as [step-ca](https://smallstep.com/docs/step-ca/). Environments never share a CA, so a leaked test certificate is worth nothing elsewhere.
- **Leaf certificates live 24 hours** (step-ca's default `defaultTLSCertDuration`) and are renewed automatically at two-thirds of their lifetime. The short lifetime is the revocation mechanism: a retired certificate stops working within a day and `step ca revoke` blocks its renewal immediately. No CRL or OCSP.
- **Two kinds of leaf certificates.** Server certificates carry the DNS names the callers use (compose service name, host FQDN in production) as SANs. Client certificates carry the identity as CN: the HD client id for callers of HD, the database role name (`onedb_api`, `onedb_owner`) for callers of PostgreSQL, because PostgreSQL's `cert` method compares the CN with the role. One process may hold both kinds: HD holds a server certificate for its listener and a client certificate for its database connection.
- **Trust is a file**, `root_ca.crt`, distributed to every process that verifies a peer: HD (`TLS_CLIENT_CA_FILE`, `DB_SSL_CA`), PostgreSQL (`ssl_ca_file`), and every consumer (`NODE_EXTRA_CA_CERTS` or an explicit `ca` option). Bootstrap against the CA pins its root fingerprint (`step ca bootstrap --fingerprint`), never a bare URL.
- **Root key offline in production.** `step ca init` produces a root and an intermediate; step-ca signs with the intermediate. In production the root key is moved off the host after init and kept encrypted; the development and test stacks keep both in the CA volume.
- **Time synchronisation is a requirement.** A 24-hour certificate with a 16-hour renewal point does not survive a host whose clock is off by hours. Every host runs NTP (`chrony` or `systemd-timesyncd`); the production runbook checks it.

### Issuance and renewal pattern

Each certificate-holding process gets a companion that owns its certificate files. In Docker Compose this is a sidecar container on the `smallstep/step-cli` image sharing a volume with the process; on a bare host it is the `step` CLI with the `cert-renewer@.timer` systemd units from the step documentation. The sidecar:

1. bootstraps trust: `step ca bootstrap --ca-url https://<ca>:9000 --fingerprint ${CA_FINGERPRINT}`;
2. requests a certificate on every start (an earlier one may have expired while the stack was stopped): `step ca certificate <subject> <file>.crt <file>.key --provisioner healthydata --provisioner-password-file /run/secrets/ca_provisioner_password [--san <dns>]...`;
3. renews for the life of the container: `step ca renew --daemon --exec "<reload command>" <file>.crt <file>.key`, and exits when the certificate has expired anyway, so that its restart issues a new one.

The reference implementation is `scripts/pki/issue-and-renew.sh`, documented in [`docs/operations/pki.md`](../operations/pki.md).

The reload command depends on the process:

- **HD** needs none: it watches its certificate files and calls `setSecureContext()` on the running server (phase 1), and swaps its database pool when its client certificate changes (phase 1b).
- **PostgreSQL** reloads its SSL files on `SIGHUP`. The sidecar runs with `pid: "service:postgres"` and sends `SIGHUP` to the postmaster; on a bare host the systemd unit runs `systemctl reload postgresql`. The shared PID namespace has two consequences for the `postgres` service: Compose starts it before the sidecar, so it waits for the certificate files in its entrypoint (`scripts/pki/wait-for-files.sh`) instead of with `depends_on`; and it runs with `init: true`, because PostgreSQL as PID 1 would adopt the sidecar's leftover processes and take their death on a sidecar stop for a crashed backend, restarting every connection.
- **Consumers** decide for themselves; the pattern is documented for them in the coordination section.

The provisioner password is the one secret of this phase. It lives in a Docker secret or in the environment's secret store, never in a compose file. Only the sidecars see it.

### HD's own stack (`docker-compose.yml`)

- New services: `ca` (`smallstep/step-ca`, volume `step_ca_data`, env `DOCKER_STEPCA_INIT_NAME`, `DOCKER_STEPCA_INIT_DNS_NAMES=ca.hd-dev.test,ca,localhost`, `DOCKER_STEPCA_INIT_PROVISIONER_NAME=healthydata`, `DOCKER_STEPCA_INIT_PASSWORD_FILE=/run/secrets/ca_provisioner_password`, health check with `step ca health` on `https://localhost:9000`), `api-cert` and `postgres-cert` (`smallstep/step-cli` sidecars as above, volumes `api_certs` and `postgres_certs`). The provisioner password is a Compose secret from `CA_PROVISIONER_PASSWORD` in `.env`.
- `CA_FINGERPRINT` is pinned in `.env` for a persistent CA (development and preview stacks, production). For an ephemeral CA (a throw-away test stack) a one-shot `ca-fingerprint` service reads the fingerprint from the fresh CA and writes **only the fingerprint** to a small `ca_fingerprint` volume that the sidecars read; every sidecar still obtains `root_ca.crt` itself with `step ca bootstrap` over the network, exactly as a host would. No volume ever carries the root certificate or a key between host groups. HD's development stack has both: the sidecars use the pinned value and stop when the handed-on one differs, and fall back to the handed-on one until the value is pinned.
- `postgres` mounts `postgres_certs` (its own host group's volume), runs with `init: true` and `wait-for-files.sh`, and starts with `-c ssl=on -c ssl_cert_file=... -c ssl_key_file=... -c ssl_ca_file=... -c ssl_min_protocol_version=TLSv1.2`. The init script `docker/postgres/initdb/30-pg-hba.sh` writes `pg_hba.conf` from the template `scripts/pki/pg-hba.sh` and the environment (`API_HOST_CIDR`): TCP over TLS only, from `net-db` only, with `scram-sha-256` for HD's role until phase 1b switches the line to `cert`.
- `api` mounts `api_certs` (its own host group's volume, which also holds the bootstrapped `root_ca.crt`) read-only and connects to PostgreSQL with `DB_SSL=true` (encrypted, not verified) until phase 1b. The phase 1 TLS variables arrive with phase 1, together with the code that reads them.
- Networks: `net-ca` (the CA and every sidecar, `internal: true`), `net-db` (`postgres` and `api` only, `internal: true`, fixed subnet `10.231.1.0/24` so it can be the `API_HOST_CIDR` of `pg_hba.conf`), `net-api` (`api` and its callers). PostgreSQL publishes no port; HD publishes `127.0.0.1:3000` (`HD_PUBLISHED_PORT`) for the operator on the machine, the role a laptop has in production.
- A new `scripts/pki/` folder holds the sidecar entrypoint (`issue-and-renew.sh`), the entrypoint wrapper (`wait-for-files.sh`) and the `pg_hba` template (`pg-hba.sh`), documented in `docs/operations/pki.md` (new) as the reference for consumers and for production.

### Acceptance criteria

- `docker compose up` brings up CA, PostgreSQL with TLS, and HD with a certificate issued by the CA; `openssl verify` of HD's certificate against the exported `root_ca.crt` succeeds (HD serves it from phase 1, where `openssl s_client -connect localhost:3000 -CAfile root_ca.crt` is part of the acceptance). PostgreSQL publishes no port, so `sslmode=verify-full` is shown from inside the stack: from HD's host group with `pg` and `/certs/root_ca.crt`, and with `psql "host=postgres.hd-dev.test sslmode=verify-full sslrootcert=/certs/root_ca.crt"` in the database host group; a connection without TLS is refused by `pg_hba.conf`.
- Certificates of 10 minutes in a test run (`CERT_DURATION=10m` on the sidecars) show both certificates renewed and PostgreSQL serving the new certificate without a restart; HD's part follows in phase 1.
- `docs/operations/pki.md` describes the pattern for compose stacks and for bare hosts (systemd timers), the root-key-offline procedure, NTP, and the recovery when the CA is down (existing certificates keep working until expiry; renewal retries every minute).

## Phase 1: TLS listener, client authentication, scopes and audit

### Configuration

New variables in `src/validation/env.schema.ts` and `.env.example`:

| Variable | Meaning |
| --- | --- |
| `TLS_MODE` | `required` (default) or `off`. `off` is refused unless `NODE_ENV` is `development` or `test` ([ADR 0011](adr-0011-fail-closed-without-node-env.md)) and logs a warning otherwise; it exists for `npm run dev` outside Docker and for the unit and e2e suites, which use `app.inject()` and never open a socket. |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | PEM files of the server certificate and key; required when `TLS_MODE=required`. Watched for changes. |
| `TLS_MIN_VERSION` | `TLSv1.2` (default) or `TLSv1.3`. |
| `TLS_CLIENT_CA_FILE`, `TLS_CLIENT_CERT` | Phase 1b; parsed now so the schema is complete. `TLS_CLIENT_CERT` is `off` (default), `optional` or `required`; a value other than `off` needs `TLS_MODE=required` and `TLS_CLIENT_CA_FILE`. Until 1b.2 such a value logged a warning at startup and `/health` reported `clientCertificates: off`, because nothing was requested or checked; since 1b.2 (2026-10-24) they are enforced as described there. |
| `AUTH_CLIENTS` | JSON array of clients, see below. Default `[]`. |
| `AUTH_DISABLED` | `true` lets an empty `AUTH_CLIENTS` pass with every request treated as an anonymous client holding all scopes. Refused unless `NODE_ENV` is `development` or `test` ([ADR 0011](adr-0011-fail-closed-without-node-env.md)). Default `false`. A request that does present a bearer credential is still authenticated with it (401 when wrong), so a consumer can test its credentials against such an HD. |
| `AUDIT_LOG_READS` | `true` logs read routes in the audit line as well. Default `false`. |
| `TRIPLE_MUTATION_TOKEN` | **Removed on 2026-10-22** (coordination rule 4). Phase 1 kept it as a deprecation: when set, the `x-triple-mutation-token` header still granted `triples:transaction` and `shapes:write` on `POST /triples/transaction`, alone as the client `triple-mutation-token` or added to a valid bearer client's scopes, and the API logged a deprecation warning at startup. Since the removal the header grants nothing, and a non-empty value is refused at startup in every environment through the `Invalid environment configuration` path of `parseEnv`, so a forgotten value cannot silently stop granting; an empty value is ignored. |

An `AUTH_CLIENTS` entry:

```json
{
  "id": "ehr-api",
  "scopes": ["triples:read", "triples:write", "validation:read"],
  "secretHashes": ["<sha256 hex>", "<sha256 hex of the next secret>"],
  "certificateSubject": "ehr-api"
}
```

- `id` matches `^[a-z0-9][a-z0-9-]{0,63}$` (no `.`, which separates id and secret in the header) and is unique.
- At least one of `secretHashes` (one to four SHA-256 hashes, for rotation: add the new hash, deploy the consumer with the new secret, remove the old hash) and `certificateSubject` (the CN of the client certificate, phase 1b; by convention equal to `id`) is present.
- `scopes` is a non-empty list of `triples:read`, `triples:write`, `triples:transaction`, `shapes:write`, `validation:read`, `validation:audit`.

An empty `AUTH_CLIENTS` without `AUTH_DISABLED=true` is a startup error in every environment, so a misconfigured stack fails in its log instead of answering `401` behind a green health check. Both refusals (empty list without the switch, the switch in production) use the `Invalid environment configuration` path of `parseEnv`.

The secret never appears in configuration, only its hash. `scripts/hash-client-secret.ts` prints the hash of a secret read from stdin (at least 32 characters) and generates a 32-byte random secret when stdin is empty. The ids HD uses itself (`anonymous`, `triple-mutation-token`, `system`) are refused as client ids; `triple-mutation-token` stays reserved after the token's removal, because older audit lines use it. At startup HD warns when a client uses the published secret of its development client (refused in production); the warning about a `TRIPLE_MUTATION_TOKEN` shorter than 32 characters went with the token.

### Credential format

`Authorization: Bearer <clientId>.<secret>`. The guard splits on the first `.`, looks the client up by id, hashes the secret and compares it to each configured hash with `timingSafeEqual`. Unknown id, wrong secret and a missing header all answer `401` with `WWW-Authenticate: Bearer` and the same body. A valid credential without the needed scope answers `403` naming the missing scope.

As built, a Fastify `onRequest` hook (`src/auth/pre-parsing-authentication.ts`) gives that `401` before the body is parsed, so an anonymous caller cannot make HD parse a body up to `HTTP_BODY_LIMIT_BYTES` and gets `401`, not `400`, for broken JSON; it lets through a valid bearer credential and `AUTH_DISABLED` (until the token's removal on 2026-10-22 also the deprecated token, whose route the guard then checked). It exempts `/health` and the `/docs` routes; a request that matches no route needs credentials too. The guard keeps authenticating and checks the scopes.

`x-on-behalf-of` is optional and opaque: at most 256 printable characters (no control characters, so it cannot break a log line or a PostgreSQL setting); otherwise `400`. HD logs and stores it verbatim and never interprets it. As built: Node hands header bytes over as Latin-1, so HD decodes the value as UTF-8 (bytes that are no valid UTF-8 answer `400`) and then requires at most 256 characters without control (C0, C1), format or line-separator characters.

### TLS listener

- `createHttpAdapter` (`src/http-adapter.ts`) receives the TLS configuration and passes `https: { key, cert, minVersion, ca?, requestCert?, rejectUnauthorized: false }` to the `FastifyAdapter` when `TLS_MODE=required`. `rejectUnauthorized` stays `false` at the TLS layer even in phase 1b, so the guard can answer `401` with a body instead of a handshake failure; `TLS_CLIENT_CERT=required` is enforced by the guard.
- A new `src/infrastructure/tls/tls-context.service.ts` reads the files, watches them (`fs.watch` on the directory, debounced, with a stat fallback for bind mounts that deliver no events) and calls `server.setSecureContext({ key, cert, ca })` on the Node `https.Server` behind Fastify when they change. A failed reload (unreadable or mismatched files) keeps the previous context and logs an error; it never takes the listener down.
- `/health` gains `tls: { mode, clientCertificates, notAfter }` next to `authentication: { mode }`, so operators and consumer stacks can see enforcement and the expiry of the current certificate. Health checks in compose files use a Node one-liner with `https` and `ca` (or `NODE_EXTRA_CA_CERTS`), not `curl -k`.

### Code

New folder `src/auth/`:

- `auth.config.ts`: the zod schema of `AUTH_CLIENTS`, the `Scope` union, `ALL_SCOPES`, the credential-type refinement (at least one of `secretHashes`, `certificateSubject`).
- `client-credentials.ts`: pure functions `parseBearer(header)`, `matchSecret(client, secret)`, SHA-256 hashing; `matchCertificate(clients, peerCertificate)` for phase 1b.
- `client-auth.guard.ts`: a global guard (`APP_GUARD` in `AppModule`, explicit `@Inject(APP_CONFIG)` and `@Inject(Reflector)`). It reads `@RequireScopes(...)` and `@Public()` metadata, authenticates (certificate first when `TLS_CLIENT_CERT` is not `off`, then bearer), checks the scopes, and stores `{ id, scopes, onBehalfOf, credential: 'bearer' | 'certificate' | 'none' }` on the request (the last for `AUTH_DISABLED`; `mutation-token`, for the deprecated token alone, went with the token on 2026-10-22). A route with neither decorator is refused with `403`, so a new route cannot be open by mistake; `tests/auth/route-scopes.spec.ts` compares the routes with the table below.
- `require-scopes.decorator.ts`, `public.decorator.ts`.
- `request-context.ts`: an `AsyncLocalStorage<RequestClient>`, read by `TripleService` (shape check) and `DatabaseService` (attribution). The guard records the client on the request; a global interceptor runs the rest of the request inside the store with `run()` (Nest binds the handler to the async context in which `next.handle()` is called). A guard cannot wrap the handler in `run()`, and `enterWith()` from a guard would depend on how Nest awaits it.
- `audit.interceptor.ts`: one structured log line (a JSON object) per mutating request: client id, credential type, `onBehalfOf`, method, route pattern (not the URL, which can carry data values), status, duration, the counts the handler reports (`inserted`, `deleted`, `batchSize`, plus `failed` of a best-effort batch and `dryRun` of a transaction preview). Logger context `Audit`. The guard writes a line with `event: refused` for every `401`, `400` and `403` it answers, with the reason (`missing`, `malformed`, `unknown-client`, `wrong-secret`, the missing scope) that the response does not tell. As built, the `onRequest` hook keeps the client it authenticated on the request, and an `onResponse` hook writes the line for a write that Fastify answers before the guard and the interceptor run (a body it cannot parse, `400`; a body above `HTTP_BODY_LIMIT_BYTES`, `413`); the route's scopes reach that hook through the Fastify route config that `@RequireScopes()` sets. A request that the interceptor or a refusal has logged gets no second line. Added on 2026-11-24 (#128): the audit lines go to a logger of their own that every `LOG_LEVEL` writes, a write's line says whether it committed (`committed`), and every line names the TCP peer of the connection (`peer`).

Route decoration:

| Route | Scope |
| --- | --- |
| `GET /health`, `GET /docs`, `GET /docs/openapi.json` | public |
| `GET /triples`, `GET /triples/:id`, `GET /triples/subjects/*`, `POST /triples/subjects/search` | `triples:read` |
| `POST /triples`, `POST /triples/batch` | `triples:write` (+ `shapes:write` when the body contains shape triples) |
| `POST /triples/transaction` | `triples:transaction` (+ `shapes:write` when inserts or deletions contain shape triples) |
| `GET /validation/capabilities`, `GET /validation/subjects/:id/shapes` | `validation:read` (+ `triples:read` for `GET /validation/subjects/:id/shapes` with `includeGraph=true`) |
| `POST /validation/dataset`, `POST /validation/subjects/*` | `validation:audit` |

### `shapes:write`

The guard cannot see parsed triples, so the check lives in `TripleService`. A write touches the shapes when one of its inserted or deleted triples

- has a SHACL term as subject, predicate or IRI object (`containsShapeTriples` in `src/validation/shacl/core-read-patterns.ts`, pure), or
- has a subject that is part of the stored shapes (`CoreDatasetRepository.touchesStoredShapes`, one query): a subject with a stored triple whose predicate or IRI object is a SHACL term (a shape, a path node), or a node of an RDF list that hangs from a list-valued SHACL parameter (`sh:in`, `sh:and`, `sh:or`, `sh:xone`, `sh:languageIn`, `sh:ignoredProperties`, `sh:path`, `sh:alternativePath`), found back over `rdf:rest` (to the head) and `rdf:first` (to an enclosing list), up to a triple with any SHACL predicate: the list of `sh:in` or `sh:and`, a sequence `sh:path`, the list under `sh:inversePath` or `sh:alternativePath`, a sequence nested in a sequence. This catches a change that uses no `sh:` term, such as a value appended to the list of `sh:in`. A class or property that a shape names (`sh:targetClass`, `sh:path` to an IRI) is not part of the shapes, and an RDF list in data is not either. A stored object counts by its RDF term kind, which the table that holds it decides ([ADR 0002](adr-0002-one-table-per-rdf-term-kind.md)), so `ex:a ex:note "http://www.w3.org/ns/shacl#NodeShape"` (a literal) does not make `ex:a` a shape.

`TripleService` reads the client from the request context and throws `ForbiddenException('shapes:write scope required')` inside the write's transaction, right after the validation lock and before anything is written, on all three write routes and also for a dry run. Under the lock the stored shapes cannot change between the check and the write, and the refusal rolls back a transaction that has written nothing. Deletions are judged by the stored triples that `mutateTriples` reads under the lock anyway. A best-effort batch is checked as a whole before its first item (and each item again in its own transaction), so a refusal writes none of it. Without a request client the check fails closed, as for a client without the scope; tests and tools that call the services directly declare HD's own work with `runAsSystem` (client `system`, every scope).

**`rdfs:subClassOf` is not a shape change (accepted design choice).** A triple `ex:Cat rdfs:subClassOf ex:Person` does change which nodes `sh:class ex:Person` accepts and which nodes `sh:targetClass ex:Person` targets, and the validator compiles such triples into its shapes graph. The check still treats them as data: class hierarchies are ordinary application data that runtime clients may legitimately write, the ADR's rule is SHACL vocabulary and the shapes themselves, and a client that may write `rdf:type` can already change what a shape targets. An application that needs its class hierarchy protected writes it with its installation client and keeps `rdfs:subClassOf` out of what its runtime client writes.

**HD's namespace is reserved.** `urn:healthydata:onedb:meta:` is reserved for HD. Until [ADR 0002](adr-0002-one-table-per-rdf-term-kind.md) it held HD's annotation triples, and HD writes nothing there now. API writes whose triples have a subject or predicate in that namespace answer `400` for every client, on all three write routes and in a dry run (in a best-effort batch the item fails with `400`), and so does a deletion by id of such a triple.

As planned, the second rule was the cached shape model of incremental validation (`isShapeChange` or the model's `shapeSubjects`). It changed while building: the model exists only with `SHACL_INCREMENTAL_VALIDATION=true` and after a full validation, so in the default configuration a client without `shapes:write` could have changed a list of `sh:in`; `isShapeChange` also counts every `rdf:first`, `rdf:rest`, `rdfs:subClassOf` and `owl:imports` triple, which would refuse an RDF list in plain data; and a check before the lock could miss a shape another client stores in the meantime. The lookup in the store under the lock has none of these gaps and costs one indexed query per write of a client without `shapes:write`.

### PostgreSQL attribution

`DatabaseService.transaction()` runs `SELECT set_config('hd.client', $1, true), set_config('hd.on_behalf_of', $2, true)` after `BEGIN` when a request client is present, and sets `application_name` to `hd:<clientId>` (truncated to 63 characters) on the same call. `true` scopes the settings to the transaction, so pooled connections carry nothing over.

### OpenAPI

`configureHttpApp` adds `.addBearerAuth()` and, from phase 1b, a `mutualTLS` security scheme (as built in 1b.2: a description instead, OpenAPI 3.0 has no such scheme type); protected controllers get `@ApiBearerAuth()`; the `x-triple-mutation-token` header is marked deprecated (and left the document with the token on 2026-10-22); each operation's description names its scope. This changes the OpenAPI document, which consumers with a contract snapshot must know in advance (coordination rule 3). As built, `@RequireScopes()` applies `@ApiBearerAuth()`, the `401` and `403` responses, the optional `x-on-behalf-of` header and an `x-required-scopes` extension per operation; `documentAuthentication` (`src/auth/openapi-security.ts`) turns the extension into the sentence in the description and, until the token's removal, marked the token header `deprecated`, which `@ApiHeader()` cannot express.

### Tests

- `tests/auth/auth-config.spec.ts`: schema (id format, hash format, at least one credential type, unknown scope, duplicate id), the two startup refusals in `parseEnv`, `TLS_MODE=off` refused in production.
- `tests/auth/client-credentials.spec.ts`: parsing, hashing, matching against several hashes, timing-safe comparison on different lengths.
- `tests/auth/client-auth.guard.spec.ts`: public routes, missing header, unknown id, wrong secret, missing scope, correct scope, `AUTH_DISABLED`, the deprecated token (since its removal: the header alone answers `401` and adds no scope to a bearer client).
- `tests/auth/shape-scope.spec.ts`: `containsShapeTriples`, and the check in `TripleService` under the lock (refusals before any write); `tests/auth.e2e-spec.ts` covers `touchesStoredShapes` against PostgreSQL.
- `tests/tls/tls-context.spec.ts`: loads a certificate generated in the test with `openssl req -x509` (available on the CI runner and the development machines), serves one request over HTTPS on an ephemeral port, replaces the files, and shows the new certificate served without restart; a broken replacement keeps the old one.
- `tests/auth.e2e-spec.ts` (`app.inject`, `TLS_MODE=off`): `403` on `POST /triples` for a read-only client; `403` on a shape insert without `shapes:write` and nothing written; `x-on-behalf-of` in the audit line; `current_setting('hd.client', true)` visible inside a transaction; `/health` reports `authentication.mode` and `tls.mode`.
- Existing e2e suites: `configureOneDbTestEnv()` sets `TLS_MODE=off` and one all-scope test client; a shared helper adds the bearer header (`tests/auth/test-client.helper.ts`: an `onRequest` hook that adds it unless a test sets `authorization` itself). `tests/dto-validation-metadata.spec.ts` is unaffected. Unit tests that call `parseEnv` with an explicit object add `TLS_MODE: 'off'` and `AUTH_DISABLED: 'true'`, `tests/validation/incremental-equivalence.spec.ts` included; its assertions are unchanged.
- The helpers set these values themselves, whatever `.env` or the job environment holds, so CI needs no new variables.

### Documentation

- `docs/api/api-layer.md`: section "Authentication, scopes and TLS" under "Cross-cutting Behavior"; the transaction section drops the token.
- `README.md`: creating a client and its hash; the TLS variables; the stack with CA; the transaction bullet.
- `.env.example`, `docker-compose.yml` (phase 0 services plus the phase 1 variables; the development client's secret documented in the README as development-only).

### Order of work

1. Config schema, pure functions, `scripts/hash-client-secret.ts`, unit tests.
2. TLS context service and listener; `/health` fields; TLS unit test.
3. Guard, decorators, request context; routes decorated; e2e suites on the test client.
4. `shapes:write` in `TripleService`.
5. Audit interceptor and PostgreSQL attribution.
6. OpenAPI, documentation, deprecation warning.

Steps 1 to 3 ship together; 4 to 6 may be separate commits in the same pull request.

### Acceptance criteria

- Without `AUTH_CLIENTS` and without `AUTH_DISABLED`, the process exits at startup with a configuration error; with `TLS_MODE=off` and a `NODE_ENV` other than `development` or `test`, an unset one included ([ADR 0011](adr-0011-fail-closed-without-node-env.md)), likewise.
- With the development stack: `curl --cacert root_ca.crt https://localhost:3000/triples` answers `401`; with a bearer of a read client `200`; a write with that client `403`; a shape insert with a write-only client `403` and no row written; the audit line and `pg_stat_activity.application_name` name the client.
- Certificate renewal (phase 0 test) leaves an open `curl --keepalive` session and new connections working.
- `npm run typecheck`, `npm test`, `tests/validation/incremental-equivalence.spec.ts` unchanged and green.

## Phase 1b: mutual TLS

Order inside the phase: PostgreSQL first (HD is the only client there, so it proves the pattern without touching consumers), then HD's own clients.

### 1b.1 HD → PostgreSQL with client certificates

**Built on 2026-10-23** (branch `feat/db-mtls`), with the deviations listed under "As built" at the end of this section.

Configuration (replaces `DB_SSL`):

| Variable | Meaning |
| --- | --- |
| `DB_SSL_MODE` | `disable`, `require`, `verify-full`. Default `verify-full`; `disable` and `require` are refused unless `NODE_ENV` is `development` or `test` ([ADR 0011](adr-0011-fail-closed-without-node-env.md)). `DB_SSL` stayed as a deprecated alias (`true` → `require`) until the consumers confirmed; **removed on 2026-10-23** (coordination rule 4), and a non-empty value is refused at startup since. |
| `DB_SSL_CA` | PEM content or file path of `root_ca.crt`; required for `verify-full`. |
| `DB_SSL_CERT`, `DB_SSL_KEY` | HD's client certificate (CN `onedb_api`) and key; when set, `DB_PASSWORD` may be empty. Watched for changes. |
| `DB_SSL_SERVERNAME` | Optional override of the name verified against the server certificate, for a connection by IP; default `DB_HOST`. node-postgres sets the name to verify from `DB_HOST` itself when that is a DNS name, so the override takes effect only for an IP address (observed in the phase 0 stack). |

Code:

- `DatabaseService` maps the mode to the `pg` option: `false`; `{ rejectUnauthorized: false }`; `{ rejectUnauthorized: true, ca, cert?, key?, servername }`. The same mapping is used by `scripts/seed.ts` and `tests/onedb-test-db.ts` through a shared `src/infrastructure/db/pg-ssl-options.ts`, so no path keeps `rejectUnauthorized: false` by accident.
- Rotation: `pg` reads the key and certificate when a connection is opened from the options object the pool was created with, so a renewed client certificate needs a new pool. `DatabaseService` watches `DB_SSL_CERT`/`DB_SSL_KEY`, creates a new `Pool` on change, routes new work to it and ends the old pool once its clients are released. `transaction()` keeps using the pool it started with.
- `ping()` reports `ssl: { mode, serverCertificateNotAfter }` for `/health`.

PostgreSQL side (`docker/postgres/initdb/30-pg-hba.sh`, documented for bare hosts in `docs/operations/pki.md`):

```
# TYPE  DATABASE  USER         ADDRESS            METHOD
hostssl onedb     onedb_api    ${API_HOST_CIDR}   cert
hostssl onedb     onedb_owner  ${ADMIN_HOST_CIDR} cert
local   all       all                             peer
hostnossl all     all          0.0.0.0/0          reject
```

`API_HOST_CIDR` is the address range HD connects from: the compose network in the stacks, the API host's address or subnet in production. The last line makes a plain-text connection impossible even when a client asks for it. Both roles exist after phase 2; until then `onedb` (the owner) uses the same `cert` line in the development stack.

Tests: `tests/db/pg-ssl-options.spec.ts` (mode mapping, production refusals, servername override); `tests/db/pool-rotation.spec.ts` with a mocked `Pool` (new pool created, old ended after release, in-flight transaction unaffected). The e2e suites keep running with `DB_SSL_MODE=disable` against the CI service container, because the test bootstrap creates the database itself and the CI PostgreSQL has no CA; one e2e in the Docker stack (`npm run smoke:tls`, a script, not vitest) verifies `verify-full` plus `cert` against the stack's PostgreSQL.

As built, deviating from or adding to the text above:

- **Precedence and refusals.** The effective mode is `DB_SSL_MODE` when set; otherwise `DB_SSL` (`true` → `require`, and also `false` → `disable`) with a deprecation warning at startup; otherwise `verify-full`. When both are set, `DB_SSL_MODE` wins and `DB_SSL` only warns. `disable` and `require` are refused in production also when they come from `DB_SSL`. Empty values count as unset. `DB_SSL_CERT` and `DB_SSL_KEY` are set together and must be file paths (they are watched); `DB_SSL_SERVERNAME` must be a DNS name. Warnings name `disable`, `require`, a certificate that `disable` leaves unused, and a `DB_SSL_SERVERNAME` that has no effect (a DNS `DB_HOST`, or a mode other than `verify-full`). A deployment that set neither `DB_SSL` nor `DB_SSL_MODE` used to connect without TLS and now stops at startup until it sets `DB_SSL_CA` (or a mode). Since `DB_SSL`'s removal on 2026-10-23 the mode is `DB_SSL_MODE` or the default `verify-full`, and a non-empty `DB_SSL` is refused at startup in every environment, also next to `DB_SSL_MODE`.
- **Mapping.** `require` presents the client certificate too (`{ rejectUnauthorized: false, cert?, key? }`), so a consumer can add the certificate before it verifies the server. `verify-full` checks the certificate's name itself with a `checkServerIdentity` against `DB_HOST`, or `DB_SSL_SERVERNAME` when `DB_HOST` is an IP address (`pgVerifiedName`), and ignores the name Node passes. Node checks against `servername`, else `host`, else the DNS name the socket connected to, else `localhost`. node-postgres sets `servername` to a DNS `DB_HOST` itself, replacing HD's, and since 8.23.1 also passes `host`; before that, for an IP address without `DB_SSL_SERVERNAME`, Node checked against `localhost` (found in the stack test), so a certificate for `localhost` would have passed, and since then it checks the IP address, the same name as HD. HD keeps its own check so that the verified name does not depend on the node-postgres version, which `package.json` allows from 8.13.1, and is decided in one place. HD's `ssl` option carries `servername` only when `DB_SSL_SERVERNAME` is given.
- **Password and certificate together.** `DB_PASSWORD` stays allowed next to a client certificate: with `pg_hba` method `scram-sha-256` PostgreSQL uses the password, with `cert` the certificate. A consumer adds the certificate first and switches `pg_hba` and removes the password afterwards.
- **Role.** The certificate's CN is the role HD connects as: `onedb` until phase 2 introduces `onedb_api`. Under a step-ca X.509 policy the certificate needs an allowed DNS SAN (`onedb.<stack>.test`), because the CA refuses a role name with an underscore as SAN and a policy lists the names it allows. HD's development stack issues it from a second sidecar of HD's host group, `api-db-cert` (`CERT_SUBJECT=onedb`, `CERT_SANS=onedb.hd-dev.test`, `CERT_NAME=db-client`, the same `api_certs` volume), and runs `pg_hba` with `PG_HBA_API_METHOD=cert` for `onedb` on the databases `onedb,postgres`.
- **Rotation.** The CA file is watched as well as the certificate and key (`src/infrastructure/files/watch-files.ts`: folder events, debounced, plus a check every 10 seconds). A new pool runs one probe query (15 s timeout) before it takes new work; a replacement that cannot be loaded keeps the current pool and is logged once until the files change again, one that cannot connect keeps it, is logged once and is retried on every check. The previous pool ends when the queries and transactions running on it are done, counted per pool by `DatabaseService`, because pg-pool serves no waiting request once `end()` has been called.
- **`/health`.** `database.ssl` reports `mode`, `serverCertificateNotAfter` (from the handshake of the most recent new connection) and also `clientCertificateNotAfter` (the certificate new connections present), ISO 8601 or `null`.
- **Smoke test.** PostgreSQL publishes no port, so the database checks run inside HD's host group: `scripts/smoke-db-tls.ts`, started by `npm run smoke:tls` through `HD_DB_CHECK_COMMAND` (`docker compose exec -T api npx tsx scripts/smoke-db-tls.ts` until ADR 0010; since then, the image holding no scripts, `docker compose run --rm --no-deps -T tools npx tsx scripts/smoke-db-tls.ts`), connects with HD's own configuration and mapping and checks TLS and the certificate's subject in `pg_stat_ssl`, the refusal without the certificate (method `cert`), the refusal without the stack's root and with PostgreSQL's IP address as `DB_HOST` without `DB_SSL_SERVERNAME`, the success with it, and the refusal without TLS. `HD_DB_RENEW_COMMAND` forces a renewal of the client certificate while requests that read the database keep running, and checks that `/health` reports the renewed certificate and that none of the requests failed.
- **Sidecar.** `scripts/pki/issue-and-renew.sh` names its staging folder after `CERT_NAME` and cleans up only its own, so two sidecars of one host group can start into the same volume at the same time.

### 1b.2 Clients of HD with client certificates

**Built on 2026-10-24** (branch `feat/client-certificates`), with the deviations listed under "As built" at the end of this section.

- `TLS_CLIENT_CERT=optional`: the listener requests a certificate (`requestCert: true`); when one is presented and chains to `TLS_CLIENT_CA_FILE`, the guard matches its CN against `certificateSubject` and authenticates the client from it; otherwise the bearer path applies. A certificate that chains but matches no client answers `401` (no fallback to bearer, so a stray certificate cannot be combined with a guessed secret).
- `TLS_CLIENT_CERT=required`: a request without a valid certificate answers `401` regardless of any bearer. Bearer secrets then remain only for clients that have no certificate yet (`secretHashes` without `certificateSubject`), which the startup log lists as a warning.
- The transition per environment is `off` → `optional` (consumers add certificates one client at a time; the audit line shows `credential: certificate` per client) → `required` once every client has switched; `secretHashes` are then removed from the entries. As built (2026-10-26): "switched" means each caller has run through a renewal of its certificate and past the expiry of the certificate it had before, with its writes still `credential: certificate` and no `certificate-ignored` warning for it; before that expiry the old certificate still authenticates, so the check proves nothing.
- Certificate subjects are the client ids; SANs are not used for client identity. The CA's certificate policy (step-ca `authority.policy.x509.allow` with `cn` and `dns` lists; a self-hosted step-ca has policies on the authority level only) restricts which names each environment's CA may issue, so a consumer cannot mint a certificate for another client's id. A certificate's SANs default to its subject; a database role such as `onedb_api` is no valid DNS name, so its certificate carries an explicit allowed SAN such as `onedb-api.<stack>.test` (see `docs/operations/pki.md`, "Certificate policy").
- `/health` reports `tls.clientCertificates` (`off`, `optional`, `required`).

Tests: `tests/tls/mtls.spec.ts` boots the HTTPS listener with a test CA created by `openssl` in the test, and checks: certificate matched to a client; certificate of an unknown CN `401`; `required` without certificate `401`; `optional` with bearer `200`; a certificate from another CA ignored (bearer path) under `optional` and `401` under `required`.

As built, deviating from or adding to the text above:

- **Under `required` a certificate is the only credential.** "Bearer secrets then remain only for clients that have no certificate yet" reads as an exception; it is not one: under `required` every request outside `/health` and `/docs` without a verified certificate answers `401`, also for a client without `certificateSubject`. The startup log names such clients (they cannot authenticate) and the `secretHashes` that are no longer used. `AUTH_DISABLED=true` with `required` is refused at startup, since there is no anonymous fallback to stand in for. The warning about the development client's public secret is left out under `required`, where no secret authenticates.
- **A bearer credential next to a certificate.** The certificate authenticates. A bearer credential beside it must name the same client (otherwise `401`, reason `conflicting-credentials`); its secret is not checked, so a caller can keep sending it while it switches and after its `secretHashes` are gone.
- **What "verified" means.** OpenSSL's verdict at the handshake (`socket.authorized`): the chain to `TLS_CLIENT_CA_FILE`, the validity period, and an extended key usage that allows client authentication (a certificate for server authentication only does not verify; step-ca's default leaf template has both). The listener keeps `rejectUnauthorized: false`, so the guard answers `401` with a body and `/health` stays reachable without a certificate; the API container's health check needs no certificate.
- **Only the CN, exactly one.** A subject with several CNs names no client and answers `401` like an unknown CN (`unknown-certificate`).
- **Validity per request.** A keep-alive connection can outlive its certificate. The guard compares the certificate's validity period with the clock on every request; an expired one counts as not verified (bearer path under `optional`, `401` under `required`, reason `certificate-expired`) and the answer carries `Connection: close`, so the client's next connection presents its renewed certificate. The certificate is read once per connection.
- **Refusal reasons** in the audit warning: `unknown-certificate`, `conflicting-credentials`, `certificate-required`, `certificate-not-verified`, `certificate-expired`, with the certificate's CN, SHA-256 fingerprint and OpenSSL's error. The `401` body and `WWW-Authenticate: Bearer` are the same as for every refusal. Added on 2026-10-26: under `optional`, a presented certificate that does not authenticate (not verified, or expired since the handshake) while the bearer credential does gives a warning `certificate-ignored` once per connection, and a refusal carries it as `ignoredCertificate`. Without it a caller whose certificate reload failed fell back to its secret unnoticed, which the review of the previews' renewals found before `required`.
- **The authenticating certificate in the audit line.** Added on 2026-10-28: a request authenticated by a client certificate gets `certificate: { fingerprint, notAfter }` in its audit line (and in a `400` or `403` refusal), and every fingerprint in the audit lines is lowercase hex without colons, the form of `step certificate fingerprint`. Caller-chosen texts in the lines are bounded and characters that could disguise a line are escaped. The fingerprint shows per request which certificate authenticated; it narrows the readiness check but does not replace the wait for the previous certificate's expiry. The line names no process, so which lines belong to one process must come from the caller's side; when it does, a process that wrote with its previous certificate and then, without a restart, with the renewed one has picked up that renewal. A single write with the renewed certificate does not show it (a caller that loads its certificate lazily at its first call shows it too). The wait itself counts per process from a renewal during its life, so a process started after the client's last renewal (a deploy, a scale-out, a restart) is tested only by the next renewal and the expiry after it. A review on 2026-10-28 corrected the first wording of this, which took one such write as proof.
- **The root is watched.** `TLS_CLIENT_CA_FILE` must be a file path; `TlsContextService` watches it with the server certificate and key and puts it into the context it swaps with `setSecureContext` (Node's `requestCert` is a server option and stays on).
- **OpenAPI.** The document is OpenAPI 3.0, which has no `mutualTLS` security scheme (3.1 has); the certificate is described in the `bearer` scheme's description and the document's description instead. Consumers with a contract snapshot see those two descriptions change.
- **The certificate policy is applied, and is weaker than the text above says.** `scripts/pki/ca-entrypoint.sh` writes `authority.policy` into the CA's `ca.json` on every start from `CA_POLICY_ALLOW_CN` and `CA_POLICY_ALLOW_DNS`, then starts step-ca; HD's stack lists its four CNs and seven DNS names. With both lists empty the file is left as it is. The policy is per CA, not per requester: it keeps out the names of other environments, but whoever holds the provisioner password can request another client's certificate of the same environment. On hosts the provisioner password is removed after issuing (`docs/operations/pki.md`), which closes that; in the Compose stacks every sidecar keeps it, which is accepted for the disposable stacks and the development previews. One provisioner per host group with a template that fixes its names would close it there too (`docs/operations/pki.md`, "What the policy does not do"); not built. step-ca checks the policy only when it signs, not when it renews, so certificates issued before a policy keep renewing; the sidecars are restarted after a policy is introduced (2026-10-26, found in the previews' review).
- **HD's development stack** runs with `TLS_CLIENT_CERT=optional` (`HD_TLS_CLIENT_CERT=required` in `.env` switches) and `TLS_CLIENT_CA_FILE=/certs/root_ca.crt`; `hd-dev` gets `certificateSubject: "hd-dev"`, and a sidecar `client-cert` in a host group of its own issues its certificate (`CERT_SUBJECT=hd-dev`, `CERT_SANS=hd-dev.hd-dev.test`, `CERT_NAME=hd-dev`), which the operator copies out for `curl` and the smoke test.
- **Smoke test.** `npm run smoke:tls` checks `tls.clientCertificates` and, with `HD_CLIENT_CERT_FILE`/`HD_CLIENT_KEY_FILE`: the certificate alone; under `optional` also with the bearer credential, a certificate of another CA alone (`401`) and with a bearer credential (`200`); under `required` the bearer credential alone and a certificate of another CA with a bearer credential (`401`); and with `HD_CA_POLICY_REFUSAL_COMMAND` the CA's refusal of another client id. The database renewal under load then reads with the client certificate. CI runs it under `optional`, recreates HD with `required` and runs it again.

### Acceptance criteria

- The development stack runs with `DB_PASSWORD` empty, `DB_SSL_MODE=verify-full` and `pg_hba.conf` without a password method; `/health` shows the database certificate's expiry; a renewal of the client certificate is followed by a new pool without a failed request.
- With `TLS_CLIENT_CERT=optional`, a `curl --cert client.crt --key client.key --cacert root_ca.crt` without `Authorization` is authenticated as that client; with `required`, a bearer-only request is `401`. (Met on 2026-10-24 in HD's development stack and its CI copy, both modes.)

## Phase 2: database roles and secrets

### Roles

- `sql/OneDB API Role.sql` (new, idempotent like `sql/OneDB Postgres.sql`): `DO` block that creates `onedb_api` when missing (`NOLOGIN` is not used; the role logs in with a certificate, so no password is set), `GRANT CONNECT`, `GRANT USAGE ON SCHEMA public`, `GRANT SELECT, INSERT, UPDATE, DELETE` on the 16 OneDB tables, `GRANT USAGE, SELECT ON ALL SEQUENCES`, `ALTER DEFAULT PRIVILEGES FOR ROLE onedb_owner ... GRANT ... TO onedb_api`. A `psql` variable `-v api_password=...` sets a password only when given, for an environment that is not yet on certificates.
- `sql/OneDB Owner Role.sql` (new, idempotent): creates `onedb_owner` as a plain role (`CREATEDB` not needed; `NOSUPERUSER`), makes it the owner of the database and of every OneDB table and sequence (`REASSIGN OWNED BY` from the bootstrap superuser). The schema file is applied as `onedb_owner` from then on, by the init script in the stacks and by the migration step in a deployment, never by the API process.
- The bootstrap superuser (`POSTGRES_USER`) exists only for `initdb` and is not used afterwards; in production it keeps a strong password in the secret store and no `pg_hba` line from the network.
- `docker/postgres/initdb/20-onedb-roles.sh` runs both files after the schema; `docker-compose.yml` connects HD as `onedb_api` with its client certificate.
- Tests keep connecting as the bootstrap superuser against the CI service container (the bootstrap creates the database and needs DDL); documented in `AGENTS.md`. `tests/onedb-roles.e2e-spec.ts` (new) applies both role files twice against the test database, checks idempotency, and checks that `onedb_api` can `INSERT` into `Triples` and cannot `CREATE TABLE` or `ALTER TABLE`.

As built in HD (2026-10-27, branch `feat/database-roles`; the consumers follow in their own stacks), deviating from or adding to the text above:

- **No `REASSIGN OWNED BY`.** The bootstrap superuser of the image also owns the system catalogs, whose ownership cannot change, so `sql/OneDB Owner Role.sql` hands over the database (`ALTER DATABASE … OWNER`) and, one by one, every table, view, sequence (those owned by a column follow their table) and function of the public schema that another role owns. Since PostgreSQL 15 the public schema belongs to `pg_database_owner`, so the database's owner owns it and may create tables in it.
- **Grants on all tables, not a list of 16.** `sql/OneDB API Role.sql` grants `SELECT, INSERT, UPDATE, DELETE` on every table and `USAGE, SELECT` on every sequence of the public schema (the schema has grown past the 16 tables since: `dtLangString`, `languageTags`, `literalDatatypes`, …), takes back writing `dataTypes` (which the schema file fills and also revokes from `PUBLIC`), and sets default privileges for tables and sequences that `onedb_owner` creates later. Narrowed on 2026-12-18 ([ADR 0008](adr-0008-values-are-erased-by-the-database-owner.md)): `SELECT` and `INSERT` on every table but `dataTypes`, `DELETE` on `Triples` only, no `UPDATE`. Both roles: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, no password.
- **The bootstrap superuser keeps its name.** It is `onedb` in HD's stack and in the consumers' existing volumes; renaming it would change nothing on an existing volume. It has no `pg_hba` line over TCP; its password comes from `.env` (`POSTGRES_PASSWORD`, required) and is used by initdb only.
- **A schema step in HD's stack.** The one-shot service `schema` with its sidecar `schema-cert` (CN `onedb_owner`, SAN `onedb-owner.hd-dev.test`) applies the schema file as `onedb_owner` on every `up`, and HD's `api` waits for it; `ADMIN_HOST_CIDR` is the `net-db` subnet it shares with HD, the role in the certificate keeps them apart. The roles themselves come from the init script on a new volume and from a one-time step by hand on an existing one (`docs/operations/pki.md`, "Database roles"), since `onedb_owner` cannot create roles.
- **The seed runs as `onedb_api`.** `sql/fixtures/10-minimal-datatype-catalog.sql` wrote into `dataTypes`, which the schema file fills itself; it is removed. The integration tests no longer run inside the stack (`docker compose exec api npm run test:integration`): they create their database, apply the schema and empty tables, as the bootstrap superuser of a disposable PostgreSQL, as in CI. `PG_HBA_DATABASE` is `onedb` only.
- **Tests.** `tests/onedb-roles.e2e-spec.ts` applies both role files twice, checks the attributes and the ownership, and, with `SET ROLE`, that `onedb_api` reads and writes rows and runs the seed fixtures but cannot write `dataTypes`, create a table or schema, alter, truncate or drop a table, or create a role; that `onedb_owner` applies the schema file again and that a table it adds is `onedb_api`'s to write but not to drop (since ADR 0008 it compares the privileges per table, `onedb_api` cannot update a row or delete one but a triple, and a later table is its to read and add to); and that `onedb_owner` cannot create roles. `scripts/smoke-db-tls.ts` (in `npm run smoke:tls`) checks in the stack that HD's role is no superuser and cannot create or truncate a table, and that HD's certificate logs in neither as `onedb_owner` nor as the bootstrap superuser.

### Secrets after phase 2

| Secret | Where | Rotation |
| --- | --- | --- |
| CA provisioner password | Docker secret / secret store, read by sidecars only | manual, rare |
| CA root key (production) | offline, encrypted | never online |
| PostgreSQL bootstrap superuser password | `.env` with `${VAR:?}` in stacks, secret store in production | manual, rare |
| Bearer client secrets | consumer side only; HD holds hashes | `secretHashes` list; gone after 1b.2 `required` |
| Database passwords for `onedb_api`, `onedb_owner` | none | n/a |

`docker-compose.yml` reads `POSTGRES_PASSWORD`, `CA_PROVISIONER_PASSWORD` (as a file-based secret) and, until 1b.2, `AUTH_CLIENTS` from the project `.env` with `${VAR:?}`; `change-me` leaves the file.

## Phase 3 (optional): identity provider

**Not built.** It is built when an environment chooses to authenticate HD's callers through an identity provider; until then the client certificate method stands, and the provider notes below are checked again at that time (decided on 2026-11-14, [decision index](README.md)). Designed on 2026-10-28 and revised the same day after an independent review (security, standards and provider facts, consistency; each finding checked by a second agent). Builds on 1b.2.

An environment with an OIDC provider can have HD accept access tokens (JWTs from the client-credentials flow) next to the client certificate, so that the provider manages which services may call HD and with which scopes. Phase 3 adds central management, not strength: the certificate already proves the caller's identity, and a token never replaces it.

### Design

- **Optional per environment, `off` by default.** `AUTH_JWT=off` leaves HD exactly as after 1b.2: no request to any provider, no new behaviour, the same OpenAPI document and `/health` answer. The choice is configuration at rollout, never a different build.
- **The certificate method is the permanent fallback.** In an enterprise environment the identity provider is given: HD's operators choose neither the product nor its features. The method of phase 1b (client certificate, scopes in `AUTH_CLIENTS`) therefore stays complete, and phase 3 never removes it. An environment whose provider cannot issue tokens for services, or that has no provider, stays on it.
- **A token never authenticates alone.** HD accepts a token only on a connection with a verified, current client certificate of the same client, and looks at the token only after the certificate has named that client.
- **Two binding levels, chosen by what the provider supports.** With `client`, HD checks that the token names the client of the certificate's CN: a stolen token is useless without a valid certificate with that CN from the environment's CA. On hosts only the client's own key gives one; in the Compose stacks any sidecar holding the provisioner password can obtain one (1b.2 "As built", the policy is per CA). With `confirmation` (RFC 8705), the token's `cnf.x5t#S256` must also be the thumbprint of the presented certificate, so the token is bound to that one certificate. Use `confirmation` where the provider supports it.
- **HD keeps the ceiling on scopes.** A client's effective scopes are the scopes in its token intersected with the `scopes` of its `AUTH_CLIENTS` entry. The provider can narrow and revoke (a disabled client gets no new token), but a mistake in a provider that HD's operators do not control cannot grant `shapes:write` to a client that HD's configuration does not allow it.
- **HD's client list stays authoritative.** A token is accepted only when its client claim equals the `tokenClientId` of the client the certificate named. Audit lines, `hd.client` and `application_name` keep naming HD's client ids, whatever ids the provider uses.
- **Service tokens only.** A token the provider issued for an end user (a delegated token for HD's audience, fetched by a consumer) is refused, so that the user's roles are never read as a service's scopes (ADR 0001, decision 3).
- **A client that has switched can be held to it.** `tokenRequired: true` on an `AUTH_CLIENTS` entry refuses that client's requests without a token, also under `optional`, the counterpart of removing `secretHashes` in 1b.2. Without it, a caller that omits its token authenticates with its certificate and its full `AUTH_CLIENTS` scopes, past the provider's narrowing and revocation.

| Situation in an environment | Configuration | Scopes managed in |
| --- | --- | --- |
| No provider, or the provider issues no tokens for services | `AUTH_JWT=off` (method of 1b.2) | `AUTH_CLIENTS` |
| Provider issues tokens, without RFC 8705 (Entra ID, see "Provider notes") | `AUTH_JWT_CERTIFICATE_BINDING=client` | the provider, within `AUTH_CLIENTS`, for clients with `tokenRequired` or under `required` |
| Provider issues certificate-bound tokens (RFC 8705, Keycloak) | `AUTH_JWT_CERTIFICATE_BINDING=confirmation` | as above |

### Configuration

| Variable | Meaning |
| --- | --- |
| `AUTH_JWT` | `off` (default), `optional` or `required`. `optional`: a request with a verified certificate is authenticated by its token when it carries one, and by the certificate as in 1b.2 when not, unless its client has `tokenRequired`. `required`: every request outside `/health` and `/docs` needs a certificate and a token. A value other than `off` needs `TLS_CLIENT_CERT` other than `off`; `required` needs `TLS_CLIENT_CERT=required`; `AUTH_DISABLED=true` with `required` is refused. |
| `AUTH_JWT_ISSUER` | The provider's issuer, compared exactly with `iss` and with the `issuer` of the discovery document; required when `AUTH_JWT` is not `off`; `https` only in production. |
| `AUTH_JWT_AUDIENCE` | HD's audience at the provider; must occur in `aud`. Required with the issuer. A token for another API, or an ID token, fails on it. Its form depends on the provider and the token version (see "Provider notes"). |
| `AUTH_JWT_JWKS_URI` | Optional; default the `jwks_uri` of the discovery document. `https` only in production, also when discovered. |
| `AUTH_JWT_JWKS_FILE` | Optional, instead of the URI: a JWKS file of public keys, watched like the certificate files, for an environment where HD cannot reach the provider. A file that cannot be read or holds a private key keeps the last good set and is logged once. The provider's key rotation then needs the file updated. |
| `AUTH_JWT_CA_FILE` | Optional: roots HD trusts for HTTPS to the provider, next to Node's default store (an enterprise CA, or the stack's root for the test issuer). Verification is never switched off. |
| `AUTH_JWT_ALGORITHMS` | Accepted signature algorithms; default `RS256,PS256,ES256`. `none` and the `HS*` family are refused, since HD holds no shared key. |
| `AUTH_JWT_CLIENT_CLAIM` | The claim that names the client; default `client_id` (RFC 9068). |
| `AUTH_JWT_SCOPES_CLAIM` | The claim that holds the scopes, a space-separated string or an array of strings; default `scope`. |
| `AUTH_JWT_SCOPE_MAP` | Optional JSON object from the provider's names to HD's scopes (`{"Triples.Read": "triples:read"}`). With a map, only its keys count, matched exactly and case-sensitively, and every value must be an HD scope (startup error otherwise); without one, the names are HD's own. Unknown names are ignored. |
| `AUTH_JWT_REQUIRED_CLAIMS` | Optional JSON object of claims a token must carry with exactly these values, for marking service tokens (Entra ID: `{"idtyp":"app"}`). |
| `AUTH_JWT_TYP` | Optional required `typ` header, such as `at+jwt`. Unset by default, a deliberate deviation from RFC 9068 §4, because Entra ID and Keycloak send `JWT` by default. |
| `AUTH_JWT_CERTIFICATE_BINDING` | `confirmation` (default) or `client`, see the design. An environment whose provider issues no bound tokens sets `client`; with `confirmation`, its tokens are refused as `token-not-bound`. |
| `AUTH_JWT_CLOCK_TOLERANCE_SECONDS` | Allowed clock skew for `exp`, `nbf` and `iat`; default `30`. |
| `AUTH_JWT_KEYS_REFRESH_SECONDS` | How often HD reloads the key set in the background; default `600`. |
| `AUTH_JWT_KEYS_MAX_STALE_SECONDS` | How long HD keeps using its last good key set when it cannot reload it; default `21600` (6 hours). Afterwards token requests answer `503`, so a key the provider withdrew during an outage stays trusted no longer than this. |

An `AUTH_CLIENTS` entry gains `tokenClientId`, the value of `AUTH_JWT_CLIENT_CLAIM` in this client's tokens (often a GUID), which requires `certificateSubject` and is unique, and `tokenRequired`, which requires `tokenClientId` and is refused together with `secretHashes`: under `TLS_CLIENT_CERT=optional` a secret would still authenticate the client without certificate or token. With `AUTH_JWT=off` both are a startup warning (not used), like a `certificateSubject` under `TLS_CLIENT_CERT=off`; under `required`, a client without `tokenClientId` cannot authenticate and is named in the startup log. When `AUTH_JWT` is not `off`, a client id that base64url-decodes to a JSON object (`e30` decodes to `{}`) is refused at startup, so a bearer value cannot be read both as a token and as a secret; no client id in use does.

```json
{
  "id": "ehr-api",
  "scopes": ["triples:read", "triples:write", "validation:read"],
  "certificateSubject": "ehr-api",
  "tokenClientId": "3f0c9a52-1d7e-4b8a-9c65-0e2b7d41a9f3",
  "tokenRequired": true
}
```

### Verification

- **Telling a token from a secret.** When `AUTH_JWT` is not `off`, a bearer value is a token when its first `.`-separated segment base64url-decodes to a JSON object (`jose`'s `decodeProtectedHeader`); otherwise it is `<clientId>.<secret>` as in phase 1. Under `off` bearer values are parsed exactly as in 1b.2. The rule does not depend on the bearer secrets being removed (coordination rule 4): under `off` and `optional`, a `<clientId>.<secret>` next to a certificate keeps its 1b.2 meaning (it must name the same client, its secret is not checked); under `required` it counts as no token.
- **Order of the checks.** HD fetches no key, checks no signature and answers no `503` before the first two steps have passed:
  1. A verified, current certificate names a client, by the rules of 1b.2; a token without one answers `401` (`token-without-certificate`).
  2. That client has a `tokenClientId`; otherwise `401` (`token-not-configured`).
  3. The header: the algorithm is on the allow list; keys or key URLs in the header (`jku`, `x5u`, `jwk`, `x5c`) are never used.
  4. The key by `kid` from HD's key set (see "Keys").
  5. `jwtVerify` with the key: signature, `iss`, `aud`, `typ` when `AUTH_JWT_TYP` is set, `requiredClaims: ['exp']` (`jose` requires `exp` only when asked), `exp` and `nbf` with the clock tolerance; HD checks itself that a present `iat` is not in the future beyond the tolerance (`jose` checks `iat` only with `maxTokenAge`).
  6. Service tokens only: a token that lacks a claim of `AUTH_JWT_REQUIRED_CLAIMS` or its value, or that carries `scp` while the scopes claim is not `scp` (a delegated token), answers `401` with `token-not-app-only`.
  7. The client claim equals the client's `tokenClientId`; a token of another client answers `401` with `conflicting-credentials`, as a bearer credential of another client does since 1b.2. A token without the client claim is `token-not-app-only`: RFC 9068 requires `client_id` in an access token, and with Keycloak only the client-credentials grant sets it (see "Provider notes").
  8. The binding: with `confirmation`, `cnf` must be present (`token-not-bound` otherwise); at both levels a present `cnf` must hold an `x5t#S256` (a `cnf` with only DPoP's `jkt` is refused) that matches the certificate (`token-binding-mismatch`). `x5t#S256` is the base64url encoding, without padding, of the SHA-256 of the DER certificate; HD's fingerprint is the same hash in lowercase hex. HD decodes the claim, requires 32 bytes, and compares the bytes with `timingSafeEqual`.
  9. The scopes: the claim, the map, the intersection with the entry's scopes.
- **No fallback.** A token that is presented and fails, also an expired one, is refused; HD never falls back to the certificate alone for that request, and neither does a `503` (the lesson of `certificate-ignored` in 1b.2).
- **Keys.** HD fetches the key set itself (its own HTTPS request with a timeout, the trust of `AUTH_JWT_CA_FILE`, no redirects) and verifies with `jose`'s `createLocalJWKSet` over the last set that loaded. `jose` refuses a private key only when it is used, so HD refuses at load a set with private members (`d`, or `oct` keys) and keeps the last good set. From a URI it loads at startup without blocking it (HD starts without the provider), repeats discovery and reloads every `AUTH_JWT_KEYS_REFRESH_SECONDS`, and keeps the last good set when a reload fails, retrying with exponential backoff up to that interval and logging once per change of state. An unknown `kid` triggers at most one reload per 30 seconds, failed attempts included, so callers cannot make HD hammer a provider that is down. The answer depends on the last attempt, scheduled or caused by a `kid`: after a successful one an unknown `kid` is `token-invalid`, also while a further reload is held back; after a failed one the request answers `503` (`code: token-keys-unavailable`, `retryable: true`), since the key may be new. Without any set loaded, or when the last successful load is older than `AUTH_JWT_KEYS_MAX_STALE_SECONDS`, token requests answer `503` as well. A JWKS file counts as current while it can be read: the staleness limit runs from the last successful read or check, and backoff and the reload for an unknown `kid` apply to the URI only. `jose`'s `createRemoteJWKSet` is not used as is: with its defaults it reloads after 10 minutes, throws instead of keeping the cached keys when that reload fails, and counts its cooldown only from a successful fetch.
- **Discovery.** The URL is `AUTH_JWT_ISSUER` without a trailing `/` plus `/.well-known/openid-configuration` (OIDC Discovery §4); the document's `issuer` must equal `AUTH_JWT_ISSUER` exactly (§4.3), and its `jwks_uri` must be `https` in production. A `404`, another issuer, a missing or non-`https` `jwks_uri` or a redirect is reported as a configuration error (`/health`: `keys: misconfigured`); a connection error, a timeout or a `5xx` as an outage (`keys: unavailable`, or `stale` with a set loaded). Both are retried with the same backoff up to the refresh interval, so that a provider still starting (a realm being imported) does not leave HD without keys; the distinction only sets `/health` and the log line.
- **Logging.** HD never logs a token. A refusal before the signature has been verified names no claim; after it, the audit line may carry the client claim and `jti`, bounded and escaped like every audit text. Refusal reasons, next to those of 1b.2: `token-without-certificate`, `token-not-configured`, `token-invalid` (with the failed check: signature, issuer, audience, type, expired, not yet valid, issued in the future, algorithm, unknown key), `token-not-app-only`, `token-not-bound`, `token-binding-mismatch`, `token-required`; and a `refused` warning with status `503` for `token-keys-unavailable`. The `401` body and `WWW-Authenticate: Bearer` are the same as for every refusal.

### Code

- `src/validation/env.schema.ts`: the variables above, their refusals and warnings; `src/auth/auth.config.ts`: `tokenClientId`, `tokenRequired`, the refusal of a client id that decodes to a JSON object.
- `src/auth/access-token.ts` (new): the key set (discovery, URI or file; reload, backoff, staleness, state for `/health`), the verifier (the steps above), the thumbprint comparison, claim and scope mapping.
- `ClientAuthenticator.authenticate` becomes asynchronous; its certificate and bearer paths stay as they are. Its result is kept per request (a `WeakMap` on the raw request), so the guard uses what the pre-parsing hook found, and computes it itself when the hook did not run. The guard's `canActivate` returns a promise. The `503` is an `HttpException` with the error payload's `code` and `retryable`; the hook writes the same body.
- The request client's credential type gains `token`. A token request's audit line has `credential: token`, the certificate as for `credential: certificate`, and `token: { client, jti }` (the client claim, `jti` when present).
- OpenAPI: `configureHttpApp` reads the configuration (`app.get(APP_CONFIG)`), and only when `AUTH_JWT` is not `off` does the `bearer` scheme's description name the token and its certificate; `bearerFormat` stays. Under `off` the document is the same as without phase 3, so a consumer that stays on certificates and keeps a contract snapshot sees no change. An environment that turns tokens on changes its own document; its consumers chose that and know it (coordination rule 3).
- `/health`: `authentication.tokens: { mode, binding, keys: 'ok' | 'stale' | 'unavailable' | 'misconfigured' | 'not-loaded', keysLoadedAt }`, only when `AUTH_JWT` is not `off`.
- `jose` 6 is ESM only. HD's CommonJS build loads it through `require(esm)`, available without a flag since Node 22.12 and without a warning since 22.13, so every machine that runs HD, the Windows development machine included, needs at least Node 22.12; otherwise pin `jose` 5, which ships CommonJS. It is pure JavaScript, without a native addon.

### Tests

- `tests/auth/auth-config.spec.ts`: `tokenClientId` and `tokenRequired` (requirements, uniqueness, `tokenRequired` with `secretHashes` refused), a client id that decodes to a JSON object (refused unless `AUTH_JWT=off`), the scope map's values, `AUTH_JWT_REQUIRED_CLAIMS`, the refusals (`AUTH_JWT` without client certificates, `required` without `TLS_CLIENT_CERT=required`, missing issuer or audience, `none`/`HS*`, URI and file together, `http` issuer or JWKS URI in production), the warnings.
- `tests/auth/access-token.spec.ts` (new): keys generated with `jose`, served as a file and from an in-process HTTPS server with a discovery document, and `cnf` computed independently from the DER certificate (`createHash('sha256').update(der).digest('base64url')`), never with HD's own fingerprint helper. Valid token; each refusal of the steps above; scopes as string and array, mapped and intersected; the keys: a provider stopped after the set loaded keeps tokens working, a failed reload backs off and keeps the set, an unknown `kid` reloads at most once per 30 seconds also after failures, a stale set answers `503`, a set with a private key is refused at load and the last good set stays, a JWKS file that has not changed for longer than the staleness limit still verifies, a discovery document with another issuer or a redirect is `misconfigured` and retried, a refused connection is `unavailable`, an unknown `kid` within the cooldown after a successful reload is `token-invalid`.
- `tests/tls/mtls.spec.ts`: the real HTTPS listener with certificate and token. A token without certificate and a certificate client without `tokenClientId` are refused without any key request (a spy on the fetch); `client` binding with the CN of another client; `confirmation` with a matching, another and a missing `cnf`; `tokenRequired` under `optional`; no fallback for an expired token; a delegated token; `optional` with a certificate only (`200`, as now); `required` with a certificate only and with a certificate and a bearer secret (`401`).
- Under `off`: the authenticator makes no outbound request; the `bearer` scheme's description and `bearerFormat` equal today's (`BEARER_SCHEME_DESCRIPTION` in `openapi-security.ts`); the documents under `off` and `optional` differ only in that description; `/health` has no `authentication.tokens` and the same keys as before. Every existing suite unchanged.
- **The token path runs in CI on every pull request**, also while no environment uses it, so it cannot rot unnoticed: the smoke test against the test issuer (below), under `optional` and `required`, both binding levels.

### HD's stack and the test issuer

- **A host group of its own.** The test issuer (`scripts/dev-token-issuer.ts`, only in the stacks) runs in the Compose profile `idp` as the host group `idp` with a sidecar `idp-cert` for its server certificate (`idp.<stack>.test`, a name added to the CA policy), on a network `net-idp` that HD (discovery and keys) and the callers (token endpoint) share with it. HD trusts it through `AUTH_JWT_CA_FILE=/certs/root_ca.crt`. The stack runs `NODE_ENV=development`, but the issuer is on `https`, so the production path is the one tested.
- **`cnf` from the connection.** Callers fetch tokens over mutual TLS with their client certificate, and the issuer computes `cnf` from the certificate on that connection, as a provider does; no volume is shared. It issues tokens only for the stack's clients; for the smoke test's negative cases (a token of another client, a `cnf` of another certificate, an expired token, a token with `scp`) it takes a request parameter that it offers only in the stack.
- **Configuration.** `HD_AUTH_JWT` and `HD_AUTH_JWT_BINDING` in `.env` (default `off`) set HD's `AUTH_JWT` and `AUTH_JWT_CERTIFICATE_BINDING`; `hd-dev` gets a `tokenClientId`.
- **Reachable from the host.** The smoke test runs on the host, as it does for HD, so the issuer publishes its token endpoint on `127.0.0.1:${HD_IDP_PUBLISHED_PORT}` (CI picks a free port, as for `HD_PUBLISHED_PORT`) and its certificate carries `localhost` too (already in the policy). It takes `iss` from its configuration, never from the `Host` header.
- **Smoke test.** `npm run smoke:tls` gets the token checks with `HD_IDP_URL` (the token endpoint): it fetches tokens with the client certificate it already uses, positive and negative, renews the certificate under token load and checks that a `confirmation`-bound token fails after the renewal and a fresh one works. CI runs it under `optional` and `required`.

### Order of work

1. Configuration, `tokenClientId` and `tokenRequired`, refusals and warnings, unit tests.
2. Key set (discovery, file, reload, backoff, staleness) and verifier; their unit tests.
3. Asynchronous authenticator, hook and guard: the order of the checks, binding, intersection, refusal reasons, `503`; the mTLS tests.
4. Audit line, `/health`, OpenAPI with the tests under `off`.
5. Test issuer, `idp` profile, smoke test and CI job.
6. Documentation: `docs/api/api-layer.md`, README, `.env.example`, `docs/operations/pki.md` (the issuer's host group), and this section marked as built.

### Acceptance criteria

- With `AUTH_JWT=off` nothing changes: no outbound request, the OpenAPI document and `/health` as before, every existing test and the smoke test green without change.
- In HD's development stack with the test issuer: under `optional` a certificate alone authenticates as in 1b.2, certificate and token authenticate with `credential: token` and the intersected scopes, a token without certificate and a token of another client answer `401`, a client with `tokenRequired` without a token answers `401`; under `confirmation` a token bound to another certificate answers `401`, and after a certificate renewal the old token fails and a new one works; under `required` a certificate alone answers `401`.
- With the issuer stopped after the keys loaded: certificate-only and token requests keep working until `AUTH_JWT_KEYS_MAX_STALE_SECONDS`, then token requests answer `503`; with the issuer stopped before the keys ever loaded, token requests answer `503` from the start; in both cases HD recovers without a restart when the issuer is back.

### Rollout and fallback

- Per environment, as in 1b.2: `off` → `optional` (callers switch one at a time; the audit line shows `credential: token` per caller, and a caller that only reads needs `AUDIT_LOG_READS=true` for it) → `tokenRequired` on each switched client → `required`. Under `optional` a caller without `tokenRequired` that sends no token still authenticates with its certificate alone, past the provider's revocation and narrowing, so an environment that adopts tokens ends on `required`.
- **No silent fallback in the caller.** A caller configured for tokens that cannot get one fails visibly; it does not quietly call with its certificate alone.
- **The provider becomes part of the availability.** When it is down, callers keep working until their cached tokens expire (a provider setting: 60 to 90 minutes by default in Entra ID, 5 minutes in a Keycloak realm), under `confirmation` at most until their next certificate renewal, and HD keeps verifying with its last key set for `AUTH_JWT_KEYS_MAX_STALE_SECONDS`. The rollback is configuration only: `AUTH_JWT=optional` (or `off`) in HD, `tokenRequired` removed, and the callers back on their certificates, which every client still has.
- **What a consumer adds:** per caller a client at the provider; the client-credentials flow over a TLS connection that presents the caller's step-ca certificate (needed for `confirmation`; the provider, or its TLS terminator, trusts the environment's root; how the caller authenticates to the provider is the provider's choice); a token cache that renews before `exp` and, under `confirmation`, discards the token when the certificate is renewed (RFC 8705 §6.3), since a bound token names one certificate and the step-ca certificates are renewed about every 16 hours; the token next to the certificate on every request; and a configuration switch between certificate and token, so one build serves both kinds of environment. HD with phase 3 under `off` changes nothing for a consumer, not its configuration, its client entries or its contract snapshot, so HD's pull request does not wait for consumer readiness, and a consumer that stays on certificates adds nothing at all; an environment switches to `optional` once its callers can.
- **Production.** HD needs HTTPS egress to the provider for discovery and keys (firewall, and a proxy if the network requires one, which Node's `fetch` does not pick up by itself; the JWKS file is the alternative), and the callers need it to the token endpoint.
- **Secrets.** HD holds none for phase 3: the key set is public. A caller's credential at the provider is the caller's (table "Secrets after phase 2").

### Provider notes

- **Entra ID.** Issues no RFC 8705 tokens for custom APIs in general availability: its "mTLS PoP" is in private preview, for app tokens only, bound to the app's Entra credential certificate rather than the step-ca one, and sent with an `MTLS_POP` authorization scheme that HD does not accept. Its v2.0 discovery document nevertheless advertises `tls_client_certificate_bound_access_tokens: true`, so support is never inferred from discovery metadata; an Entra environment sets `AUTH_JWT_CERTIFICATE_BINDING=client`. Token versions differ: v1.0 (the default while the API's `requestedAccessTokenVersion` is null or 1) has the issuer `https://sts.windows.net/{tenant}/`, `aud` the application ID URI or client ID as requested, and the client in `appid`; v2.0 has the issuer `https://login.microsoftonline.com/{tenant}/v2.0`, `aud` always the API's client ID, and the client in `azp`. A service's permissions are in `roles` (`AUTH_JWT_SCOPES_CLAIM=roles`); app role values may contain `:`, so HD's own scope names work without a map. Configure the optional claim `idtyp` and `AUTH_JWT_REQUIRED_CLAIMS={"idtyp":"app"}`; delegated tokens carry `scp` and are refused. `typ` is always `JWT`, so `AUTH_JWT_TYP` stays unset.
- **Keycloak.** Supports RFC 8705 certificate-bound tokens per client (`confirmation`); the token endpoint then needs mutual TLS with the environment's root in Keycloak's truststore. HD's audience reaches `aud` through a hardcoded Audience mapper (Audience Resolve adds a client only for client roles under `resource_access`, which `AUTH_JWT_SCOPES_CLAIM` does not read). Keep `AUTH_JWT_CLIENT_CLAIM=client_id` (`clientId` for a client whose mapper predates Keycloak 21.1): the "Client ID" mapper sets it from a session note that only the client-credentials grant writes, so a user token of the same client lacks it and is refused. `azp` is not a safe choice, since Keycloak puts it into every token of the client, user tokens included, and Keycloak's user tokens carry `scope`, not `scp`. Enable only the service-accounts flow on the callers' clients; with "always use lightweight access tokens" the `client_id` claim is dropped and the tokens are refused, not let through. `typ` is `JWT` unless the client option to use `at+jwt` (Keycloak 26.2 and later) is on. The default access token lifespan is 5 minutes (1 minute in the master realm).

### Not offered

- **A token without a client certificate.** It would be a bearer credential again, a step back from 1b.2. If an environment ever cannot give its callers certificates, allowing that is a decision for an amendment of ADR 0001, not a configuration value.
- **Opaque tokens** that only the provider can read: introspection (RFC 7662) costs a request to the provider per token, which may be cached at the cost of a revocation window (a JWT has the same window until `exp`); JWT access tokens only.
- **Tokens of end users and token exchange** (RFC 8693), refused as described under "Verification". End users stay in the application API, and `x-on-behalf-of` stays the way to name them (ADR 0001, decisions 3 and 4).
- **Other proof-of-possession schemes**: DPoP (RFC 9449) and Entra's `MTLS_POP`.

## Rollout per environment

### Development

- `npm run dev` outside Docker: `TLS_MODE=off`, `DB_SSL_MODE=disable` against a local PostgreSQL, `AUTH_CLIENTS` with one development client; the warning in the log is expected.
- `docker compose up`: the full chain (CA, TLS, `verify-full`, `cert`); the only way to exercise phase 0 and 1b locally.
- Switching this working copy to a phase branch changes what consumer stacks that build from it run (coordination rule 6).

### Stacks as if on separate hosts

Every Docker stack that runs HD (HD's own, the consumers', the preview) is laid out as the production hosts are, so that the stack tests the production configuration and not a convenient variant of it. Since [ADR 0010](adr-0010-reference-production-image.md) HD's own stack runs HD's reference image, the build under `NODE_ENV=production`, as a deployment does; before, it ran the development runner on a mount of the working copy. A consumer's stack does so when it runs that image too.

- **Host groups.** A host group is a process plus its certificate sidecar(s), sharing a `*_certs` volume and nothing else: `ca`; `postgres` + `postgres-cert`; `healthydata` + `healthydata-cert` + `healthydata-db-cert`; the application API + its sidecar; migration tooling + its sidecar. A volume is never mounted by two host groups.
- **One network per hop**, with fixed subnets: `net-ca` (every host group ↔ the CA, port 9000 only), `net-db` (HD and the migration tooling ↔ PostgreSQL, `internal: true`), `net-api` (the application API and the test runner ↔ HD), and the application's own networks. The application API is not on `net-db`, so it cannot reach PostgreSQL at all; the test runner is not on `net-db` either. `pg_hba.conf` uses the `net-db` subnet as `API_HOST_CIDR`, so the firewall rule and the database rule are both real in the stack.
- **Names as in production.** Each host group gets a network alias in a domain-like form (`healthydata.<stack>.test`, `postgres.<stack>.test`, `ca.<stack>.test`) next to the compose service name, and certificates carry those aliases as SANs; callers use the aliases. The SAN handling, `DB_HOST` and `DB_SSL_SERVERNAME` are then exercised the way they are on hosts.
- **Trust over the network only.** Each sidecar runs `step ca bootstrap --fingerprint` against the CA; the fingerprint comes from `.env` (persistent CA) or from the `ca_fingerprint` volume (ephemeral CA). `root_ca.crt` reaches the host-side test scripts through an export after `up`, the equivalent of handing an operator the root certificate.
- **Published ports** only for what an operator on the machine needs: HD and the application API on `127.0.0.1` (and, with phase 3's `idp` profile in HD's own stack, the test issuer's token endpoint); PostgreSQL and the CA are not published. Administrative database access is `docker compose exec postgres psql` over the local socket, the equivalent of a shell on the database host.
- **Same text, different values.** The variables of a host group in the stack (`TLS_*`, `DB_*`, `AUTH_CLIENTS`, `API_HOST_CIDR`, the sidecar's subject and SANs) are the variables of the corresponding host in production; moving a host group to a real host changes values, never the set of variables or the scripts.
- **What a stack cannot mimic** is listed rather than hidden: NTP is the machine's, not per host group; a `SIGHUP` via `pid: "service:postgres"` stands for `systemctl reload postgresql`; and `internal: true` stands for a firewall. The production runbook covers the three.

### Test and CI

- Vitest: `app.inject()`, `TLS_MODE=off`, `DB_SSL_MODE=disable`; TLS and mTLS are covered by the unit tests with `openssl`-generated certificates. The CI PostgreSQL service stays as it is.
- The Docker smoke stacks of the consumers get an **ephemeral CA**: `step-ca` initialised on every stack start into an anonymous volume, the fingerprint shared through the `ca_fingerprint` volume, all certificates issued at start by the sidecars over `net-ca`. Nothing is persisted, nothing is secret; the provisioner password is a fixed development value in the compose file, like the fixed smoke secrets today. The stack follows the host-group layout above.
- `npm run smoke:tls` (new script, runs in HD's CI after `docker compose up`): verifies the listener certificate, `401` without credentials, `verify-full` and `cert` on the database connection, and a forced renewal. Phase 1 shipped it without the database checks, which came with 1b.1 (`scripts/smoke-db-tls.ts` in HD's host group, and a forced renewal of the database client certificate under load): `scripts/smoke-tls.ts` checks the chain and host name, that plain HTTP is not served, `/health`, the identical `401` without and with a wrong credential, `200` with a credential, and a forced renewal (`HD_RENEW_COMMAND`) or the sidecar's own (`HD_RENEW_WAIT_MS`) with a keep-alive connection opened before it; 1b.2 added the client-certificate checks for `optional` and `required` and the CA's refusal of a name outside its policy. CI runs it in a separate job on a disposable copy of HD's stack with its own project name, a free published port and its own `net-db` subnet (`HD_NET_DB_SUBNET`), because the self-hosted runner shares Docker with other stacks.

### Preview

- A **persistent CA volume**; `step ca init` runs once; the fingerprint is written to the consumer's `.env` by hand once (`docker compose exec ca step ca root`), which is the pinned bootstrap of phase 0; `root_ca.crt` for the host-side scripts is exported after `up`. The stack follows the host-group layout above.
- Order: phase 0 (CA and PostgreSQL TLS, HD still plain), then phase 1 with `TLS_MODE=required` and `AUTH_CLIENTS`, then 1b.1, then 1b.2 `optional` → `required`, then phase 2. Each step: dataset fingerprint before and after (the consumers have such scripts), `/health` checked, no volume reset, no data touched. The CA volume is backed up with the database volume.
- Rollback per step is configuration only (`TLS_MODE`, `TLS_CLIENT_CERT`, `DB_SSL_MODE`, `pg_hba.conf`), never a data change.

### Production: HD and PostgreSQL on different hosts

The plan treats this as the normal case. Three hosts (application API, HD, PostgreSQL) and a CA.

- **Names.** Every host has a stable DNS name; certificates are issued for those names (`healthydata.<domain>`, `postgres.<domain>`), never for IP addresses. `DB_HOST` is the name in the PostgreSQL certificate; `DB_SSL_SERVERNAME` exists for the exception.
- **CA placement.** step-ca runs on its own small host, or on the HD host; never on the PostgreSQL host (the database host has the smallest attack surface and keeps it). Both the HD host and the PostgreSQL host need to reach the CA on 9000 for renewal; the application hosts too, for their client certificates. The CA's data directory is backed up; the root key is offline.
- **Firewall.** PostgreSQL 5432 accepts only the HD host (and the migration host); HD 3000 (or 443) accepts only the application hosts; CA 9000 accepts the hosts that renew. `pg_hba.conf` repeats the same restriction with `API_HOST_CIDR`, so a firewall mistake alone does not open the database.
- **Renewal on hosts.** The step `cert-renewer@.timer` systemd units (every 15 minutes, renew at two-thirds lifetime, reload the dependent service) replace the sidecars. The PostgreSQL unit's reload is `systemctl reload postgresql`; HD's unit needs no reload command.
- **Time.** NTP on all hosts, checked by the runbook; a drift alert well below the renewal margin.
- **Monitoring.** `/health` (`tls.notAfter`, `database.ssl.serverCertificateNotAfter`) scraped; an alert when a certificate has less than six hours left, which means renewal has failed at least twice.
- **Break glass.** When the CA is down, existing certificates keep working until expiry (24 hours at most) and renewal retries every minute; the runbook's first step is restoring the CA from backup, not issuing long-lived certificates by hand. A manually issued certificate from the offline root is the last resort and is revoked after use.
- **Migrations.** The schema is applied from a migration host or pipeline as `onedb_owner` with its own client certificate; the HD process never holds `onedb_owner`.

## Coordination with consumers

Every application that uses HD is affected by phase 0, 1, 1b and 2, and the consumers follow HD's `main` closely: their CI clones it, and their Docker stacks build it from `main` or from a local working copy. A change that enforces TLS or authentication therefore reaches them on their next build, not on a release they pick. The consumers keep their own impact analysis and plan in their own repositories; HD records only the rules of the game. The known consumers, and per change their confirmation, are listed in the pinned issue [#241](https://github.com/SynArch-NL/HealthyData/issues/241), and the documents do not name consumers.

Rules that HD commits to:

1. **Compatible in both directions.** A consumer that already sends `Authorization` and already trusts the CA works against an HD with and without phase 1; an HD with phase 1 refuses only requests without credentials. Consumers therefore send credentials and trust the root first, HD enforces second. The same holds for client certificates under `TLS_CLIENT_CERT=optional`.
2. **Phase 1 merges only after every known consumer confirms readiness.** The phase 1 pull request lists the consumers and their confirmation as a merge precondition. Readiness means: a CA in the consumer's stacks (phase 0 pattern), HD's URL on `https` with the root trusted by every caller, credentials on the consumer's `main` for every caller (the application API, installation and migration tooling, test scripts), its HD-facing test suite run green against the phase 1 branch, and its contract snapshot, when it keeps one, regenerated from that branch so it can merge on the same day.
3. **Contract changes are announced in the pull request.** The OpenAPI document changes in phase 1 (bearer scheme, deprecated header, scopes in descriptions), in 1b (mutual TLS scheme) and when the deprecated header is removed (done on 2026-10-22: the `x-triple-mutation-token` parameter left `POST /triples/transaction`).
4. **Deprecations last until the consumers have switched.** `TRIPLE_MUTATION_TOKEN`, `DB_SSL`, the `x-triple-mutation-token` header and, after 1b.2, bearer secrets are removed in a separate pull request after every known consumer has confirmed it no longer uses them. `TRIPLE_MUTATION_TOKEN` and the header were removed this way on 2026-10-22, `DB_SSL` on 2026-10-23; a non-empty `TRIPLE_MUTATION_TOKEN` or `DB_SSL` is a startup error since, so a stack that still sets one fails in its log instead of silently losing the grant or changing its database TLS.
5. **Phase 0, 1b and 2 are consumer changes too.** Consumers run the CA and the sidecars in their stacks in the host-group layout (networks per hop, trust over the network, no published database port), create the roles with HD's idempotent SQL files from their own database init, issue client certificates for their clients, and switch `DB_USER` and `pg_hba.conf`. HD does nothing of this from the API process.
6. **On a shared development machine, consumer stacks may build HD from this working copy.** Checking out a phase branch here changes what those stacks run on their next rebuild or restart. During development the consumers' credentials and trust must already be in place, or their stacks are rebuilt from `main` instead.
7. **HD's own `docker-compose.yml` and `.env.example` reach no consumer.** Consumers run HD from their own compose files, so every new variable, service and volume in this plan is theirs to add. Its `Dockerfile` is the reference image since [ADR 0010](adr-0010-reference-production-image.md): a consumer builds it from its checkout of HD, or keeps a Dockerfile of its own and follows the reference. "Production" means any `NODE_ENV` but `development` or `test`, an unset one included ([ADR 0011](adr-0011-fail-closed-without-node-env.md)); the reference image sets `production`. A consumer whose HD runs as production cannot use `AUTH_DISABLED`, `TLS_MODE=off` or `DB_SSL_MODE=disable`, and must configure clients and certificates before it runs an HD with phase 1.
8. **The CA pattern is documented once**, in `docs/operations/pki.md`, including the sidecar entrypoint, the systemd units and the certificate policy; consumers copy it rather than inventing their own.

What HD expects of a consumer, in generic terms:

- one client per caller with the least scopes: a runtime client without `shapes:write` and `validation:audit`, a separate client for installation and migration tooling, a separate client for test scripts; the same split for client certificates in 1b;
- a test that proves the runtime client needs no `shapes:write` (the full suite green with that client);
- end-user authentication and authorization in the consumer, HD never exposed to browsers and no HD route proxied unchanged, recorded in the consumer's architecture documentation;
- trust of the environment's root CA in every caller (`NODE_EXTRA_CA_CERTS` or an explicit `ca`), health checks that verify the certificate instead of skipping verification, and a renewal sidecar for every client certificate;
- secrets and the provisioner password outside the repository, with fixed values only for disposable test stacks;
- a check on `authentication.mode` and `tls.clientCertificates` in `/health` where a stack script or test suite needs to know what HD enforces;
- for phase 2, the roles in their PostgreSQL: the two role files, run once by the superuser over the local socket on an existing volume and by an init script on a new one; HD's `DB_USER=onedb_api` with a client certificate of that CN (SAN in the stack's domain); their schema service as `onedb_owner` with its own certificate; `pg_hba` lines for both roles (`PG_HBA_API_USER`, `ADMIN_HOST_CIDR`, `PG_HBA_OWNER_USER`); the names in the CA's policy, and a fresh issue of the changed sidecars (step-ca checks the policy only when it signs); `POSTGRES_PASSWORD` out of the compose files; and a check that HD's role cannot create or truncate a table. HD with phase 2 changes nothing for a consumer that still connects as `onedb`, so the consumers switch when they are ready;
- for 1b.2, a client-certificate sidecar for every caller of HD in the caller's host group (CN the client id, a DNS SAN the CA's policy allows), callers that present the certificate and pick up a renewed one on new connections (they read the files per connection or replace their HTTP agent when the files change), `certificateSubject` in HD's `AUTH_CLIENTS` entries, the certificate policy on the stack's CA (`ca-entrypoint.sh` with every CN and DNS name of the stack), and `TLS_CLIENT_CERT=optional` with `TLS_CLIENT_CA_FILE`; a check, after each caller has run past the expiry of the certificate it had before its last renewal (counted per process from a renewal during its life, so a process started after the last renewal waits for the next one; the `certificate.fingerprint` in the audit line, since 2026-10-28, shows per request which certificate authenticated, but does not replace that wait), that the audit line shows `credential: certificate` for every caller and there is no `certificate-ignored` warning for it (audit lines cover writes; a caller that only reads needs `AUDIT_LOG_READS=true` for the check); then `required`, after which the callers stop sending bearer secrets and the `secretHashes` leave `AUTH_CLIENTS` (rule 4). An HD without 1b.2 parses `TLS_CLIENT_CERT` and `certificateSubject` but asks for no certificate and warns that they are not enforced, so the sidecars and the presenting callers can arrive first;
- for 1b.1, a client-certificate sidecar for HD's database connection in HD's host group (CN the database role HD connects as, a DNS SAN the CA's policy allows, its own `CERT_NAME` such as `db-client` in HD's `*_certs` volume), and `DB_SSL_MODE=verify-full`, `DB_SSL_CA`, `DB_SSL_CERT` and `DB_SSL_KEY` next to the `DB_SSL=true` and `DB_PASSWORD` that an HD from before 1b.1 reads (it ignores the new variables; an HD with 1b.1 ignores `DB_SSL` when `DB_SSL_MODE` is set and uses the password as long as `pg_hba` says `scram-sha-256`). `pg_hba` method `cert` and an empty `DB_PASSWORD` follow once HD with 1b.1 is on `main`; `DB_SSL` went when HD removed it on 2026-10-23 (rule 4); HD refuses it since.

## Out of scope

- Authorization of end users, roles, or any domain concept in HD (ADR 0001, decision 3).
- Per-tenant or per-namespace isolation inside one store (ADR 0001, option C).
- Row-level security or per-user database roles.
- Hardware-bound keys (TPM, HSM) for devices; the client-certificate path is the extension point when a device scenario arrives.
- A service mesh or SPIFFE/SPIRE; CRL or OCSP distribution.
- Access tokens without a client certificate, opaque tokens, and tokens of end users (phase 3, "Not offered").
- Rate limiting per client. Worth adding when HD gets a client outside the trusted network; it does not depend on tokens, and the pre-parsing hook refuses unauthenticated requests before a per-client limit could count them, so it needs a design of its own (moved out of phase 3 on 2026-10-28).
