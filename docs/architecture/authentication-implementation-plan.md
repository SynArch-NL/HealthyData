# Authentication, authorization and transport security: implementation plan

Implements [ADR 0001](adr-0001-authentication-and-authorization.md). Phases 0, 1, 1b and 2 are built; phase 3 is optional, chosen per environment, and not built. A status line under each phase heading says which. For a built phase this document keeps what was decided and why. What HD does now is described in [`docs/api/api-layer.md`, "Authentication, scopes and TLS"](../api/api-layer.md#authentication-scopes-and-tls) (the contract, the client certificates, the audit lines, the database connection and `/health`), in [`docs/operations/pki.md`](../operations/pki.md) (the certificate authority, the certificates, `pg_hba.conf` and the database roles, in a stack and on hosts) and in the README ("Authentication, scopes and TLS", "Local Docker workflow", "Continuous integration"). The built phases as they were planned, with their configuration, code, tests, order of work and acceptance criteria, are in this document at commit `add4847`; that text is history, and the code it names has changed since.

Throughout the plan, HD, PostgreSQL and the consuming application API are treated as **three processes that may run on three different hosts**. The test and preview stacks run everything in Docker on one machine, but **as if on separate hosts**: every process and its certificate sidecar form a "host group" with its own Docker network per hop, trust is obtained from the CA over the network and never through a shared volume, and the only things a host group shares with another are a network connection and the CA fingerprint. The configuration of a stack and of a real multi-host deployment is therefore the same text with different host names and address ranges; see "Stacks as if on separate hosts" under the rollout section.

## Summary of the decisions

The [decision index](README.md) is the entry point; ADR 0001 records the decisions, and this table summarizes the choices for the plan.

| Decision | Choice |
| --- | --- |
| Transport to HD | TLS mandatory; HD terminates TLS itself (no plain-HTTP listener in production) |
| Transport HD → PostgreSQL | TLS with `verify-full`; client certificate authentication (`cert`), no database password |
| Service identity, phase 1 | `Authorization: Bearer <clientId>.<secret>` with hashed secrets and scopes |
| Service identity, phase 1b | mTLS: a client certificate whose CN is the client's `certificateSubject` (by convention its id); bearer and certificate are two credential types of one `AUTH_CLIENTS` entry |
| Certificate authority | step-ca, one CA per environment, 24-hour leaf certificates with automatic renewal; `openssl` only for the certificates that the tests and the smoke test create |
| Service identity, phase 3 (optional, not built) | an access token from the environment's identity provider, accepted only together with the client certificate of the same client; `off` by default, chosen per environment; the certificate method of 1b stays the fallback |
| Hardware-bound keys (TPM) | not now; the extension point when a concrete device scenario arrives |
| Not chosen | service mesh, SPIFFE/SPIRE, CRL/OCSP, an identity provider as a requirement, access tokens without a client certificate |

## Phase 0: PKI and trust

**Status: built on 2026-10-19** ([commit note](../commits/2026-10-19-pki-phase-0.md)). The current pattern, scripts and procedures are in [`docs/operations/pki.md`](../operations/pki.md).

Everything after this phase needs certificates, so the CA and the way certificates reach the processes came first. Decided, and why:

- **One CA per environment** (development stack, test stack, preview, production), run as [step-ca](https://smallstep.com/docs/step-ca/). Environments never share a CA, so a leaked test certificate is worth nothing elsewhere.
- **Leaf certificates live 24 hours** and are renewed automatically at two thirds of their lifetime. The short lifetime is the revocation mechanism: a retired certificate stops working within a day, and `step ca revoke` blocks its renewal at once. No CRL or OCSP, which would need infrastructure to distribute them.
- **Two kinds of leaf certificates.** Server certificates carry the DNS names their callers use as SANs. Client certificates carry the identity as CN: for a caller of HD the `certificateSubject` of its client, by convention the client id; for a caller of PostgreSQL the database role (`onedb_api`, `onedb_owner`), because PostgreSQL's `cert` method compares the CN with the role. HD holds both kinds: a server certificate for its listener and a client certificate for its database connection.
- **Trust is a file**, `root_ca.crt`, which every process that verifies a peer obtains from the CA over the network and checks against the root's fingerprint (`step ca bootstrap --fingerprint`): never a bare URL, and never a root copied between hosts.
- **The root key is offline in production.** step-ca signs with the intermediate key and needs the root key only for a new intermediate.
- **Time synchronisation is a requirement.** A 24-hour certificate renewed after 16 hours does not survive a host whose clock is off by hours.
- **A companion per certificate owns its files**: a sidecar container in a Compose stack, the `step` CLI with systemd timers on a host. The sidecar issues a certificate on every start, because one from an earlier run may have expired while the stack was stopped, and renews it for the life of the container. The reference implementation is `scripts/pki/issue-and-renew.sh`.
- **The reload depends on the process.** HD needs none: it watches its certificate files. PostgreSQL reloads its certificate on `SIGHUP`, so its sidecar shares its PID namespace, which is why PostgreSQL waits for its certificate files itself and runs behind an init (pki.md, "PostgreSQL").
- **The provisioner password is the one secret of the CA.** It lives in a Compose secret or the environment's secret store, never in a compose file, and only the CA and the sidecars see it.
- **HD's own stack is laid out as if on separate hosts** ("Stacks as if on separate hosts" below), so that it tests the configuration of a deployment.

## Phase 1: TLS listener, client authentication, scopes and audit

**Status: built on 2026-10-20** ([commit note](../commits/2026-10-20-auth-phase-1-clients-scopes-tls.md)); the deprecated `x-triple-mutation-token` header and `TRIPLE_MUTATION_TOKEN` were removed on 2026-10-22 ([commit note](../commits/2026-10-22-remove-mutation-token.md)). The current contract is in [`docs/api/api-layer.md`, "Authentication, scopes and TLS"](../api/api-layer.md#authentication-scopes-and-tls).

Decided, and why:

- **HD terminates TLS itself** (`TLS_MODE=required`, the default), because HD, PostgreSQL and the application API may run on different hosts, and a configuration that differs between the stacks and production is not tested (ADR 0001, decision 6). HD reloads a renewed certificate without a restart, and a replacement that cannot be loaded keeps the current one, so a bad renewal never takes the listener down. `TLS_MODE=off` exists for `npm run dev` and the tests and is refused unless `NODE_ENV` is `development` or `test` ([ADR 0011](adr-0011-fail-closed-without-node-env.md)).
- **A bearer credential `<clientId>.<secret>` per client, with scopes** (`AUTH_CLIENTS`): quick to roll out to the consumers, and replaced as the identity of choice by the client certificates of phase 1b. HD holds only SHA-256 hashes of the secrets ([standing decisions](standing-decisions.md#client-secrets-are-hashed-with-sha-256-without-key-stretching)), up to four per client, so that a secret can be rotated without downtime.
- **Every refused credential gets the same `401`**: a missing or malformed header, an unknown client and a wrong secret. The reason goes to the audit line only, so the answer does not tell a caller which part was wrong.
- **Authentication comes before the body is parsed** (a Fastify `onRequest` hook), so a caller without credentials cannot make HD parse a body up to `HTTP_BODY_LIMIT_BYTES`.
- **A route names its scopes or is public.** A route that does neither is refused with `403`, so a new route cannot be open by mistake.
- **HD refuses to start without a client** unless `AUTH_DISABLED=true`, which production refuses, so a misconfigured stack fails in its log instead of answering `401` behind a green health check.
- **`x-on-behalf-of` is opaque** and bounded to 256 printable characters, so it cannot break a log line or a PostgreSQL setting; HD logs it and never interprets it (ADR 0001, decisions 3 and 4).
- **One audit line per write**, a JSON object that names the route pattern rather than the URL, which can carry data values. Each transaction of a request sets `hd.client`, `hd.on_behalf_of` and `application_name` local to the transaction, so a pooled connection carries nothing over to the next request.
- **The OpenAPI document names the scopes of each operation**, so a consumer sees them in its contract.

The scopes of the routes, which `tests/auth/route-scopes.spec.ts` compares with the routes HD registers:

| Route | Scope |
| --- | --- |
| `GET /health`, `GET /docs`, `GET /docs/openapi.json` | public |
| `GET /triples`, `GET /triples/:id`, `GET /triples/subjects/*`, `POST /triples/subjects/search` | `triples:read` |
| `POST /triples`, `POST /triples/batch` | `triples:write` (+ `shapes:write` when the write touches the shapes, below) |
| `POST /triples/transaction` | `triples:transaction` (+ `shapes:write` when its inserts or deletions touch the shapes) |
| `GET /validation/capabilities`, `GET /validation/subjects/:id/shapes` | `validation:read` (+ `triples:read` for `GET /validation/subjects/:id/shapes` with `includeGraph=true`) |
| `POST /validation/dataset`, `POST /validation/subjects/*` | `validation:audit` |

### `shapes:write`

The guard cannot see parsed triples, so the check lives in `TripleService`. A write touches the shapes when one of its inserted or deleted triples

- has a SHACL term as subject, predicate or IRI object (`containsShapeTriples` in `src/validation/shacl/core-read-patterns.ts`, pure), or
- has a subject that is part of the stored shapes (`CoreDatasetRepository.touchesStoredShapes`, one query): a subject with a stored triple whose predicate or IRI object is a SHACL term (a shape, a path node), or a node of an RDF list that hangs from a list-valued SHACL parameter (`sh:in`, `sh:and`, `sh:or`, `sh:xone`, `sh:languageIn`, `sh:ignoredProperties`, `sh:path`, `sh:alternativePath`), found back over `rdf:rest` (to the head) and `rdf:first` (to an enclosing list), up to a triple with any SHACL predicate: the list of `sh:in` or `sh:and`, a sequence `sh:path`, the list under `sh:inversePath` or `sh:alternativePath`, a sequence nested in a sequence. This catches a change that uses no `sh:` term, such as a value appended to the list of `sh:in`. A class or property that a shape names (`sh:targetClass`, `sh:path` to an IRI) is not part of the shapes, and an RDF list in data is not either. A stored object counts by its RDF term kind, which the table that holds it decides ([ADR 0002](adr-0002-one-table-per-rdf-term-kind.md)), so `ex:a ex:note "http://www.w3.org/ns/shacl#NodeShape"` (a literal) does not make `ex:a` a shape.

`TripleService` reads the client from the request context and refuses with `403` `shapes:write scope required` inside the write's transaction, right after the validation lock and before anything is written, on all three write routes and also for a dry run. Under the lock the stored shapes cannot change between the check and the write, and the refusal rolls back a transaction that has written nothing. Deletions are judged by the stored triples that `mutateTriples` reads under the lock anyway. A best-effort batch is checked as a whole before its first item, outside the lock, and each item again in its own transaction, so a refusal writes none of it. Without a request client the check fails closed, as for a client without the scope; tests and tools that call the services directly declare HD's own work with `runAsSystem` (client `system`, every scope).

**`rdfs:subClassOf` is not a shape change (accepted design choice).** A triple `ex:Cat rdfs:subClassOf ex:Person` does change which nodes `sh:class ex:Person` accepts and which nodes `sh:targetClass ex:Person` targets, and the validator compiles such triples into its shapes graph. The check still treats them as data: class hierarchies are ordinary application data that runtime clients may legitimately write, the ADR's rule is SHACL vocabulary and the shapes themselves, and a client that may write `rdf:type` can already change what a shape targets. An application that needs its class hierarchy protected writes it with its installation client and keeps `rdfs:subClassOf` out of what its runtime client writes.

**HD's namespace is reserved.** `urn:healthydata:onedb:meta:` is reserved for HD. Until [ADR 0002](adr-0002-one-table-per-rdf-term-kind.md) it held HD's annotation triples, and HD writes nothing there now. API writes whose triples have a subject or predicate in that namespace answer `400` for every client, on all three write routes and in a dry run (in a best-effort batch the item fails with `400`), and so does a deletion by id of such a triple.

**Why the stored shapes, and not the shape model of incremental validation.** The plan first named that model. It exists only with `SHACL_INCREMENTAL_VALIDATION=true` and after a full validation, so in the default configuration a client without `shapes:write` could have changed a list of `sh:in`; its test of a shape change (`isShapeChange`) also counts every `rdf:first`, `rdf:rest`, `rdfs:subClassOf` and `owl:imports` triple, which would refuse an RDF list in plain data; and a check before the lock could miss a shape that another client stores in the meantime. The lookup in the store under the lock has none of these gaps and costs one indexed query per write of a client without `shapes:write`.

## Phase 1b: mutual TLS

**Status: built**, 1b.1 on 2026-10-23 and 1b.2 on 2026-10-24. PostgreSQL came first: HD is the only client there, so it proved the pattern without touching the consumers. HD's own clients followed.

### 1b.1 HD → PostgreSQL with client certificates

**Status: built on 2026-10-23** ([commit note](../commits/2026-10-23-db-mtls-core.md)); `DB_SSL`, which it replaced, was removed the same day ([commit note](../commits/2026-10-23-remove-db-ssl.md)). The current behaviour is in [`docs/api/api-layer.md`, "Authentication, scopes and TLS"](../api/api-layer.md#authentication-scopes-and-tls) ("Database connection") and in pki.md ("HD and other callers").

Decided, and why:

- **`DB_SSL_MODE=verify-full` by default**, with `disable` and `require` refused in production: a connection that does not verify the server's certificate is open to whoever sits in between. A non-empty `DB_SSL`, the boolean it replaced, stops HD at startup, so a forgotten value cannot silently change the connection's TLS.
- **`pg_hba` method `cert` and no database password**: PostgreSQL authenticates HD by the CN of its client certificate, so there is no password to leak or rotate. `DB_PASSWORD` may stay set during a switch; PostgreSQL uses whichever the `pg_hba` method asks for.
- **HD checks the name in the server certificate itself** (`DB_HOST`, or `DB_SSL_SERVERNAME` when `DB_HOST` is an IP address), so that the verified name does not depend on the node-postgres version: before node-postgres 8.23.1, Node checked an IP address without a server name against `localhost`.
- **A renewed client certificate gets a new connection pool.** `pg` reads the certificate and key from the options the pool was created with whenever it opens a connection, so only a new pool presents the renewed certificate. HD watches the certificate, the key and, when it is a file, the root; the new pool takes work once it has connected, and the previous one ends when the work running on it is done.
- **One mapping of the TLS settings for every path** (`src/infrastructure/db/pg-ssl-options.ts`, used by HD, the seed and the test bootstrap), so no path keeps an unverified connection by accident.
- **The database checks of the smoke test run inside HD's host group** (`scripts/smoke-db-tls.ts`), because PostgreSQL publishes no port.

### 1b.2 Clients of HD with client certificates

**Status: built on 2026-10-24** ([commit note](../commits/2026-10-24-client-certificates-core.md)); the `certificate-ignored` warning followed on 2026-10-26 ([commit note](../commits/2026-10-26-certificate-ignored-warning.md)) and the authenticating certificate in the audit line on 2026-10-28 ([commit note](../commits/2026-10-28-audit-certificate-fingerprint.md)). The current behaviour is in [`docs/api/api-layer.md`, "Authentication, scopes and TLS"](../api/api-layer.md#authentication-scopes-and-tls) ("Client certificates") and in pki.md ("Certificate policy").

Decided, and why:

- **`TLS_CLIENT_CERT` is `off`, `optional` or `required`.** A verified certificate authenticates the client whose `certificateSubject` is its CN; only the CN counts, not the SANs.
- **No fallback to the bearer credential** when a verified certificate names no client, so a stray certificate cannot be combined with a guessed secret. A bearer credential next to a certificate must name the same client.
- **Under `required` the certificate is the only credential**, also for a client without `certificateSubject`, which then cannot authenticate; `AUTH_DISABLED=true` cannot be combined with it.
- **The handshake does not fail over the certificate.** The listener keeps `rejectUnauthorized: false` and HD judges OpenSSL's verdict per request, so a refusal is a `401` with a body, and `/health` stays reachable without a certificate.
- **Validity per request.** A keep-alive connection can outlive its certificate, so HD compares the validity period with the clock on every request, and answers on such a connection with `Connection: close`, so that the client's next connection presents its renewed certificate.
- **A certificate that does not authenticate is not silent** (`certificate-ignored`). Without the warning, a caller whose certificate reload had failed fell back to its secret unnoticed.
- **The transition per environment is `off`, `optional`, `required`**, and `required` only once every caller has run through a renewal of its certificate and past the expiry of the certificate it had before: until then the old certificate still authenticates, so the audit lines prove nothing (the API layer document has the check in full).
- **The CA's certificate policy applies per CA, not per requester** (a decision in the [index](README.md)). It keeps out the names of other environments, but whoever holds the provisioner password can request another client's certificate of the same environment. On hosts the provisioner password is removed after issuing, which closes that; in the Compose stacks every sidecar keeps it, which is accepted for the disposable stacks and the development previews. One provisioner per host group with a template that fixes its names would close it there too; it is not built (pki.md, "What the policy does not do"). step-ca checks the policy when it signs, not when it renews, so the sidecars issue afresh after a policy is introduced or narrowed.
- **The OpenAPI document describes the certificate in the descriptions** of the `bearer` scheme and of the document, because OpenAPI 3.0 has no `mutualTLS` security scheme.

## Phase 2: database roles and secrets

**Status: built on 2026-10-27** ([commit note](../commits/2026-10-27-database-roles.md)); HD's role was narrowed on 2026-12-18 by [ADR 0008](adr-0008-values-are-erased-by-the-database-owner.md). The current roles and procedures are in pki.md ("Database roles").

Decided, and why:

- **HD connects as `onedb_api`**, which reads rows, adds rows and deletes triples, and nothing else (`sql/OneDB API Role.sql`, ADR 0008), so a compromised API process cannot alter the schema or rewrite a stored value. The role file grants on every table of the schema rather than on a list, because the schema grows, and sets default privileges for the tables a later schema version creates.
- **The schema is applied as `onedb_owner`** (`sql/OneDB Owner Role.sql`), by a migration step and never by HD; in HD's stack the one-shot service `schema` does it on every `up`.
- **No `REASSIGN OWNED BY`**: the bootstrap superuser also owns the system catalogs, which cannot change hands, so the owner role file hands over the database and its tables one by one.
- **The bootstrap superuser keeps its name** (`onedb` in HD's stack), since renaming it would change nothing on an existing volume. It has no `pg_hba` line over TCP, and its password is used by initdb only.
- **The superuser creates the roles**: an init script on a new volume, a step by hand on an existing one, since `onedb_owner` cannot create roles.
- **Both roles log in with a client certificate whose CN is the role**, with an explicit DNS SAN that the CA's policy allows, because a role name with an underscore is no DNS name.
- **The seed runs as `onedb_api`**, so the fixture that wrote into `dataTypes` went. The integration tests no longer run inside the stack (`docker compose exec api npm run test:integration`): they log in as the superuser of a disposable PostgreSQL, as in CI, create their database and apply the schema and the role files, and run HD's statements as `onedb_api` ("Tests and the database" in [AGENTS.md](../../AGENTS.md#tests-and-the-database)).

### Secrets after phase 2

| Secret | Where | Rotation |
| --- | --- | --- |
| CA provisioner password | Compose secret or secret store, read by the CA and the sidecars only | manual, rare |
| CA root key (production) | offline, encrypted | never online |
| PostgreSQL bootstrap superuser password | `.env` in the stacks, secret store in production | manual, rare |
| Bearer client secrets | caller side only; HD holds hashes | `secretHashes` list; gone once an environment runs `TLS_CLIENT_CERT=required` |
| Database passwords for `onedb_api`, `onedb_owner` | none | n/a |

HD's `docker-compose.yml` takes `POSTGRES_PASSWORD` from the project `.env` with `${POSTGRES_PASSWORD:?…}`, so it does not start without one, and `CA_PROVISIONER_PASSWORD` as a Compose secret from the environment; neither has a value in the compose file. Its clients come from `HD_AUTH_CLIENTS`, by default the development client `hd-dev` with its client certificate and without a secret.

## Phase 3 (optional): identity provider

**Status: not built.** It is built when an environment chooses to authenticate HD's callers through an identity provider; until then the client certificate method stands, and the provider notes below are checked again at that time (decided on 2026-11-14, [decision index](README.md)). Designed on 2026-10-28 and revised the same day after an independent review (security, standards and provider facts, consistency; each finding checked by a second agent). Builds on 1b.2.

An environment with an OIDC provider can have HD accept access tokens (JWTs from the client-credentials flow) next to the client certificate, so that the provider manages which services may call HD and with which scopes. Phase 3 adds central management, not strength: the certificate already proves the caller's identity, and a token never replaces it.

### Design

- **Optional per environment, `off` by default.** `AUTH_JWT=off` leaves HD exactly as after 1b.2: no request to any provider, no new behaviour, the same OpenAPI document and `/health` answer. The choice is configuration at rollout, never a different build.
- **The certificate method is the permanent fallback.** In an enterprise environment the identity provider is given: HD's operators choose neither the product nor its features. The method of phase 1b (client certificate, scopes in `AUTH_CLIENTS`) therefore stays complete, and phase 3 never removes it. An environment whose provider cannot issue tokens for services, or that has no provider, stays on it.
- **A token never authenticates alone.** HD accepts a token only on a connection with a verified, current client certificate of the same client, and looks at the token only after the certificate has named that client.
- **Two binding levels, chosen by what the provider supports.** With `client`, HD checks that the token names the client of the certificate's CN: a stolen token is useless without a valid certificate with that CN from the environment's CA. On hosts only the client's own key gives one; in the Compose stacks any sidecar holding the provisioner password can obtain one (1b.2: the policy is per CA). With `confirmation` (RFC 8705), the token's `cnf.x5t#S256` must also be the thumbprint of the presented certificate, so the token is bound to that one certificate. Use `confirmation` where the provider supports it.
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

- `src/config/env.schema.ts`: the variables above, their refusals and warnings; `src/config/auth.config.ts`: `tokenClientId`, `tokenRequired`, the refusal of a client id that decodes to a JSON object.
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

- **A host group of its own.** The test issuer (`scripts/dev-token-issuer.ts`, only in the stacks) runs in the Compose profile `idp` as the host group `idp` with a sidecar `idp-cert` for its server certificate (`idp.<stack>.test`, a name added to the CA policy), on a network `net-idp` that HD (discovery and keys) and the callers (token endpoint) share with it. HD trusts it through `AUTH_JWT_CA_FILE=/certs/root_ca.crt`. The stack's HD runs under `NODE_ENV=production` ([ADR 0010](adr-0010-reference-production-image.md)), which takes only an `https` issuer, so the production path is the one tested.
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

- `npm run dev` outside Docker: `TLS_MODE=off`, `DB_SSL_MODE=disable` against a local PostgreSQL, `AUTH_CLIENTS` with one development client (`.env.example`); the warnings in the log are expected.
- `docker compose up`: the full chain (CA, TLS, `verify-full`, `cert`, the database roles) around HD's reference image, which runs under `NODE_ENV=production`; the only way to exercise the certificates locally.
- Switching this working copy to another branch changes what consumer stacks that build from it run (coordination rule 6).

### Stacks as if on separate hosts

Every Docker stack that runs HD (HD's own, the consumers', the preview) is laid out as the production hosts are, so that the stack tests the production configuration and not a convenient variant of it. Since [ADR 0010](adr-0010-reference-production-image.md) HD's own stack runs HD's reference image, the build under `NODE_ENV=production`, as a deployment does. A consumer's stack does so when it runs that image too.

- **Host groups.** A host group is a process plus its certificate sidecar(s), sharing a `*_certs` volume and nothing else: the CA; PostgreSQL and its sidecar; HD and its two sidecars (its server certificate and its client certificate for PostgreSQL); the application API and its sidecar; the migration tooling and its sidecar. A `*_certs` volume is never mounted by two host groups; the only volume they share is the `ca_fingerprint` volume, which holds the root's fingerprint and nothing else: what the sidecars trust when the fingerprint is not pinned ([pki.md, "The fingerprint"](../operations/pki.md#the-fingerprint)). HD's own stack lists its host groups in [pki.md, "Compose stacks: as if on separate hosts"](../operations/pki.md#compose-stacks-as-if-on-separate-hosts).
- **One network per hop**, with fixed subnets where a rule names them: `net-ca` (every sidecar ↔ the CA), `net-db` (HD and the migration tooling ↔ PostgreSQL, `internal: true`), `net-api` (the application API and the test runner ↔ HD), and the application's own networks. The application API is not on `net-db`, so it cannot reach PostgreSQL at all; the test runner is not on `net-db` either. `pg_hba.conf` uses the `net-db` subnet as `API_HOST_CIDR`, so the firewall rule and the database rule are both real in the stack.
- **Names as in production.** Each host group gets a network alias in a domain-like form (`healthydata.<stack>.test`, `postgres.<stack>.test`, `ca.<stack>.test`) next to the compose service name, and certificates carry those aliases as SANs; callers use the aliases. The SAN handling, `DB_HOST` and `DB_SSL_SERVERNAME` are then exercised the way they are on hosts.
- **Trust over the network only.** Each sidecar runs `step ca bootstrap --fingerprint` against the CA; the fingerprint comes from `.env` (persistent CA) or from the `ca_fingerprint` volume (ephemeral CA). `root_ca.crt` reaches the host-side test scripts through an export after `up`, the equivalent of handing an operator the root certificate.
- **Published ports** only for what an operator on the machine needs: HD and the application API on `127.0.0.1`; PostgreSQL and the CA are not published. Administrative database access is `docker compose exec postgres psql` over the local socket, the equivalent of a shell on the database host.
- **Same text, different values.** The variables of a host group in the stack (`TLS_*`, `DB_*`, `AUTH_CLIENTS`, `API_HOST_CIDR`, the sidecar's subject and SANs) are the variables of the corresponding host in production; moving a host group to a real host changes values, never the set of variables or the scripts.
- **What a stack cannot mimic** is listed rather than hidden: NTP is the machine's, not per host group; a `SIGHUP` via `pid: "service:postgres"` stands for `systemctl reload postgresql`; and `internal: true` stands for a firewall. On hosts, [pki.md, "Hosts in production"](../operations/pki.md#hosts-in-production) covers the three: NTP on every host, the reload by the renewal unit, and the firewall next to `pg_hba.conf`.

### Test and CI

- Vitest: `app.inject()` with `TLS_MODE=off` and `DB_SSL_MODE=disable`; the TLS and mTLS unit tests start a real HTTPS listener with certificates that `openssl` creates in the test. The CI PostgreSQL service has no CA.
- The Docker smoke stacks of the consumers get an **ephemeral CA**: `step-ca` initialised on every stack start into an anonymous volume, the fingerprint shared through the `ca_fingerprint` volume, all certificates issued at start by the sidecars over `net-ca`. Nothing is persisted, nothing is secret; the provisioner password is a fixed development value in the compose file, like the stack's other fixed smoke secrets. The stack follows the host-group layout above.
- HD's CI runs `npm run smoke:tls` and `npm run smoke:renewal` against a disposable copy of HD's own stack, with its own project name, a free published port and its own `net-db` subnet (`HD_NET_DB_SUBNET`); the README ("Continuous integration") lists what they check.

### Preview

- A **persistent CA volume**: step-ca initialises it once, the root's fingerprint is pinned in the stack's `.env` once (pki.md, "The fingerprint"), which is the pinned bootstrap of phase 0, and `root_ca.crt` for the host-side scripts is exported after `up` (pki.md, "The root on the host"). The stack follows the host-group layout above.
- Order, for an environment that takes the phases one by one: phase 0 (CA and PostgreSQL TLS), then phase 1 with `TLS_MODE=required` and `AUTH_CLIENTS`, then 1b.1, then 1b.2 `optional` → `required`, then phase 2. Each step: dataset fingerprint before and after, `/health` checked, no volume reset, no data touched. The CA volume is backed up with the database volume.
- Rollback per step is configuration only (`TLS_MODE`, `TLS_CLIENT_CERT`, `DB_SSL_MODE`, `pg_hba.conf`), never a data change.

### Production: HD and PostgreSQL on different hosts

The plan treats this as the normal case. Three hosts (application API, HD, PostgreSQL) and a CA. pki.md ("Hosts in production", "Recovery") has the procedures.

- **Names.** Every host has a stable DNS name; certificates are issued for those names (`healthydata.<domain>`, `postgres.<domain>`), never for IP addresses. `DB_HOST` is the name in the PostgreSQL certificate; `DB_SSL_SERVERNAME` exists for the exception.
- **CA placement.** step-ca runs on its own small host, or on the HD host; never on the PostgreSQL host (the database host has the smallest attack surface and keeps it). Both the HD host and the PostgreSQL host need to reach the CA on 9000 for renewal; the application hosts too, for their client certificates. The CA's data directory is backed up; the root key is offline.
- **Firewall.** PostgreSQL 5432 accepts only the HD host and the migration host; HD 3000 (or 443) accepts only the application hosts; CA 9000 accepts the hosts that renew. `pg_hba.conf` repeats the same restriction with `API_HOST_CIDR` and `ADMIN_HOST_CIDR`, so a firewall mistake alone does not open the database.
- **Renewal on hosts.** The step `cert-renewer@.timer` systemd units (every 15 minutes, renew at two thirds of the lifetime, reload the dependent service) replace the sidecars. The PostgreSQL unit's reload is `systemctl reload postgresql`; HD's unit needs no reload command.
- **Time.** NTP on all hosts (pki.md, "Hosts in production"); a drift alert well below the renewal margin.
- **Monitoring.** `/health` (`tls.notAfter`, `database.ssl.serverCertificateNotAfter`, `database.ssl.clientCertificateNotAfter`) scraped; an alert when a certificate has less than six hours left, which means renewal has failed at least twice.
- **Break glass.** When the CA is down, existing certificates keep working until expiry (24 hours at most) and renewal retries; restoring the CA from backup comes first, not issuing long-lived certificates by hand ([pki.md, "Recovery"](../operations/pki.md#recovery)). A manually issued certificate from the offline root is the last resort and is revoked after use.
- **Migrations.** The schema is applied from a migration host or pipeline as `onedb_owner` with its own client certificate; the HD process never holds `onedb_owner`.

## Coordination with consumers

Every application that uses HD is affected by phase 0, 1, 1b and 2, and the consumers follow HD's `main` closely: their CI clones it, and their Docker stacks build it from `main` or from a local working copy. A change that enforces TLS or authentication therefore reaches them on their next build, not on a release they pick. The consumers keep their own impact analysis and plan in their own repositories; HD records only the rules of the game. The known consumers, and per change their confirmation, are listed in the pinned issue [#241](https://github.com/SynArch-NL/HealthyData/issues/241), and the documents do not name consumers.

Rules that HD commits to:

1. **Compatible in both directions.** A consumer that already sends `Authorization` and already trusts the CA works against an HD with and without phase 1; an HD with phase 1 refuses only requests without credentials. Consumers therefore send credentials and trust the root first, HD enforces second. The same holds for client certificates under `TLS_CLIENT_CERT=optional`.
2. **Phase 1 merged only after every known consumer had confirmed readiness**, which its pull request listed as a merge precondition. Readiness meant: a CA in the consumer's stacks (phase 0 pattern), HD's URL on `https` with the root trusted by every caller, credentials on the consumer's `main` for every caller (the application API, installation and migration tooling, test scripts), its HD-facing test suite run green against the phase 1 branch, and its contract snapshot, when it keeps one, regenerated from that branch so it could merge on the same day.
3. **Contract changes are announced in the pull request.** The OpenAPI document changed in phase 1 (bearer scheme, deprecated header, scopes in descriptions), in 1b.2 (the client certificate in the descriptions, since OpenAPI 3.0 has no mutual TLS scheme) and when the deprecated header was removed on 2026-10-22 (the `x-triple-mutation-token` parameter left `POST /triples/transaction`).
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
- for 1b.2, a client-certificate sidecar for every caller of HD in the caller's host group (CN the client id, a DNS SAN the CA's policy allows), callers that present the certificate and pick up a renewed one on new connections (they read the files per connection or replace their HTTP agent when the files change), `certificateSubject` in HD's `AUTH_CLIENTS` entries, the certificate policy on the stack's CA (`ca-entrypoint.sh` with every CN and DNS name of the stack), and `TLS_CLIENT_CERT=optional` with `TLS_CLIENT_CA_FILE`; a check, after each caller has run past the expiry of the certificate it had before its last renewal (counted per process from a renewal during its life, so a process started after the last renewal waits for the next one; the `certificate.fingerprint` in the audit line, since 2026-10-28, shows per request which certificate authenticated, but does not replace that wait), that the audit line shows `credential: certificate` for every caller and there is no `certificate-ignored` warning for it (audit lines cover writes; a caller that only reads needs `AUDIT_LOG_READS=true` for the check); then `required`, after which the callers stop sending bearer secrets and the `secretHashes` leave `AUTH_CLIENTS` (rule 4). An HD from before 1b.2 parsed `TLS_CLIENT_CERT` and `certificateSubject` but asked for no certificate and warned that they were not enforced, so the sidecars and the presenting callers could arrive first;
- for 1b.1, a client-certificate sidecar for HD's database connection in HD's host group (CN the database role HD connects as, a DNS SAN the CA's policy allows, its own `CERT_NAME` such as `db-client` in HD's `*_certs` volume), `DB_SSL_MODE=verify-full`, `DB_SSL_CA`, `DB_SSL_CERT` and `DB_SSL_KEY`, `pg_hba` method `cert` and an empty `DB_PASSWORD`. During the switch a consumer set them next to the `DB_SSL=true` and `DB_PASSWORD` that an HD from before 1b.1 read; HD removed `DB_SSL` on 2026-10-23 (rule 4), and a stack that still sets it stops HD at startup.

## Out of scope

- Authorization of end users, roles, or any domain concept in HD (ADR 0001, decision 3).
- Per-tenant or per-namespace isolation inside one store (ADR 0001, option C).
- Row-level security or per-user database roles.
- Hardware-bound keys (TPM, HSM) for devices; the client-certificate path is the extension point when a device scenario arrives.
- A service mesh or SPIFFE/SPIRE; CRL or OCSP distribution.
- Access tokens without a client certificate, opaque tokens, and tokens of end users (phase 3, "Not offered").
- Rate limiting per client. Worth adding when HD gets a client outside the trusted network; it does not depend on tokens, and the pre-parsing hook refuses unauthenticated requests before a per-client limit could count them, so it needs a design of its own (moved out of phase 3 on 2026-10-28).
