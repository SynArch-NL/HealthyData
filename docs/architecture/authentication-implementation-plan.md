# Authentication and authorization: implementation plan

Implements [ADR 0001](adr-0001-authentication-and-authorization.md). Three phases; each is one or two pull requests with its own commit note under `docs/commits/`. Phase 1 and 2 are independent of each other and can run in parallel; phase 3 is optional and waits for a consumer that needs it.

## Phase 1: client authentication, scopes and audit logging

### Configuration

New variables in `src/validation/env.schema.ts` and `.env.example`:

| Variable | Meaning |
| --- | --- |
| `AUTH_CLIENTS` | JSON array of clients: `[{"id":"ehr-api","secretHashes":["<sha256 hex>"],"scopes":["triples:read","triples:write"]}]`. Parsed and validated by zod: unique ids matching `^[a-z0-9][a-z0-9-]{0,63}$` (no `.`, which separates id and secret in the header), one to four 64-character hex hashes per client, known scope names. Default `[]`. |
| `AUTH_DISABLED` | `true` lets an empty `AUTH_CLIENTS` pass with every request treated as an anonymous client holding all scopes. Refused when `NODE_ENV=production`. Default `false`. |

An empty `AUTH_CLIENTS` without `AUTH_DISABLED=true` is a startup error in **every** environment, not only in production. The alternative, an API that starts and answers `401` to everything while `/health` stays green, is the failure mode a consumer stack discovers last: its health check passes and the first real call fails. Failing at startup names the cause in the log and keeps the container unhealthy.

`secretHashes` is a list so that a secret can be rotated without downtime: add the hash of the new secret, deploy the consumer with the new secret, remove the old hash. Any listed hash authenticates.
| `TRIPLE_MUTATION_TOKEN` | Deprecated. When set, the header still grants `triples:transaction` and `shapes:write` on `POST /triples/transaction` for one release, and the API logs a deprecation warning at startup. Removed in the release after. |

`AUTH_CLIENTS` is JSON in one variable rather than one variable per field because the client list is small (one to three services per instance), zod validates the whole structure in one place, and no new variable is needed when a client is added. The secret itself never appears in the configuration: only its SHA-256 hash does, so a leaked configuration does not leak the credential. A helper script `scripts/hash-client-secret.ts` prints the hash of a secret read from stdin.

Both refusals (empty list without the switch, the switch in production) use the `Invalid environment configuration` error path of `parseEnv`, so they surface the same way as any other configuration error.

### Credential format

`Authorization: Bearer <clientId>.<secret>`. The guard splits on the first `.`, looks up the client by id, hashes the secret with SHA-256 and compares the hash to the configured one with `timingSafeEqual`. Unknown id and wrong secret both answer `401` with `WWW-Authenticate: Bearer` and the same body, so the two cases are indistinguishable to the caller. A missing header answers `401` as well; a valid credential without the needed scope answers `403` with the missing scope in the message.

Bearer is chosen over a custom header because the same header carries a JWT in phase 3, so consumers do not change when HD moves to an identity provider. Secrets are at least 32 characters of a cryptographically random source; `scripts/hash-client-secret.ts` also generates one when stdin is empty.

`x-on-behalf-of` is optional and opaque: at most 256 characters, printable characters only (no control characters, so it cannot break a log line or a PostgreSQL setting). A value outside those limits answers `400`. HD stores and logs it verbatim and never interprets it; whether it is an IRI, an OIDC subject or an employee number is the consumer's choice.

### Code

New folder `src/auth/` (no Nest or DB code outside the guard itself, so the parsing and matching stay unit-testable):

- `auth.config.ts`: the zod schema of `AUTH_CLIENTS`, the `Scope` union type and `ALL_SCOPES`.
- `client-credentials.ts`: pure functions `parseBearer(header)`, `matchClient(clients, id, secret)`, SHA-256 hashing.
- `client-auth.guard.ts`: a global guard registered as `APP_GUARD` in `AppModule`, with explicit `@Inject(APP_CONFIG)` and `@Inject(Reflector)`. It reads `@RequireScopes(...)` metadata from the handler, `@Public()` to skip (`/health`, the Swagger routes), and stores `{ id, scopes, onBehalfOf }` on the request as `request.client`.
- `require-scopes.decorator.ts`, `public.decorator.ts`: `SetMetadata` wrappers.
- `request-context.ts`: an `AsyncLocalStorage<RequestClient>` entered by the guard, so services and `DatabaseService` can read the current client without threading it through every signature.
- `audit.interceptor.ts`: a global interceptor that logs one structured line per request on a mutating route (`POST` on `/triples*` and `/validation/*`): client id, `onBehalfOf`, method, route, status, duration, and the triple counts the handler reports (`inserted`, `deleted`, `batchSize`). Uses the Nest `Logger` with a fixed context `Audit`, so the line is filterable in the log sink. Read routes are not logged by default (volume); `AUDIT_LOG_READS=true` turns them on.

Route decoration:

| Route | Scope |
| --- | --- |
| `GET /health` | public |
| `GET /docs`, `GET /docs/openapi.json` | public |
| `GET /triples`, `GET /triples/:id`, `GET /triples/subjects/*`, `POST /triples/subjects/search` | `triples:read` |
| `POST /triples`, `POST /triples/batch` | `triples:write` (+ `shapes:write` when the body contains shape triples) |
| `POST /triples/transaction` | `triples:transaction` (+ `shapes:write` when inserts or deletions contain shape triples) |
| `GET /validation/capabilities`, `GET /validation/subjects/:id/shapes` | `validation:read` |
| `POST /validation/dataset`, `POST /validation/subjects/*` | `validation:audit` |

### `shapes:write`

The guard cannot see parsed triples, so the check lives in `TripleService`, which already receives `TripleCreateInput[]` and, for the transaction, the triples to delete. A new pure function `containsShapeTriples(triples, model?)` in `src/validation/shacl/core-read-patterns.ts` returns true when any subject, predicate or object IRI starts with `http://www.w3.org/ns/shacl#`, or when `isShapeChange(triple, model)` is true for the cached shape model when one is available. `TripleService` reads the current client from `request-context.ts` and throws `ForbiddenException('shapes:write scope required')` before the transaction starts, so no validation or write runs for a refused request. The lexical part guarantees the check never misses a triple that introduces SHACL vocabulary; the model part also catches a triple on an existing shape subject that uses no `sh:` term (for example an `rdfs:label` on a shape). A `rdf:type` whose object is an `sh:` class is covered by the lexical rule.

### PostgreSQL attribution

`DatabaseService.transaction()` runs `SELECT set_config('hd.client', $1, true), set_config('hd.on_behalf_of', $2, true)` right after `BEGIN` when a request client is present. `true` scopes the setting to the transaction, so pooled connections carry nothing over. The values are visible in `pg_stat_activity` only for the running transaction; to keep them in the server log, set `log_line_prefix` to include `%a` and the API sets `application_name` to `hd:<clientId>` on the same call (truncated to 63 characters). No table, trigger or extension is involved.

### Authentication status in `/health`

`GET /health` stays public and gains `authentication: { mode: 'enforced' | 'disabled' }`. The field tells a consumer's stack script or test suite whether this HD enforces credentials, so a suite can run its `401`/`403` checks only against an HD that enforces, and a stack can refuse to start a consumer without credentials against an enforcing HD. It reveals nothing about the configured clients.

### OpenAPI

`configureHttpApp` adds `.addBearerAuth()` to the `DocumentBuilder`, and every protected controller gets `@ApiBearerAuth()`. The `ApiHeader` for `x-triple-mutation-token` is marked deprecated. The description of each operation names its scope.

### Tests

- `tests/auth/client-credentials.spec.ts`: parsing, hashing, matching, timing-safe comparison on different lengths.
- `tests/auth/client-auth.guard.spec.ts`: public routes, missing header, unknown id, wrong secret, missing scope, correct scope; `AUTH_DISABLED` behaviour; the two refusals in `parseEnv` (empty list without the switch, the switch in production); several `secretHashes` on one client.
- `tests/auth/shape-scope.spec.ts`: `containsShapeTriples` with and without a cached model.
- `tests/auth.e2e-spec.ts`: a client with `triples:read` only gets `403` on `POST /triples`; a client without `shapes:write` gets `403` on a shape insert and nothing is written; `x-on-behalf-of` appears in the audit line (spy on `Logger`); `set_config` values are visible with `SELECT current_setting('hd.client', true)` inside a transaction.
- Existing e2e suites set `AUTH_CLIENTS` to one test client with all scopes in `configureOneDbTestEnv()` (`tests/onedb-test-db.ts`) and send its bearer header from one shared helper; `tests/dto-validation-metadata.spec.ts` is unaffected because the guard adds no `@Body()` or `@Query()` parameters.
- CI (`.github/workflows/ci.yml`) passes the same test client through the environment.

### Documentation

- `docs/api/api-layer.md`: new section "Authentication and scopes" under "Cross-cutting Behavior"; the transaction section drops the token and names the scope.
- `README.md`: the development and Docker sections show how to create a client and its hash; the transaction bullet is updated.
- `.env.example`: the new variables with a commented example client.
- `docker-compose.yml`: `AUTH_CLIENTS` with a development client whose secret is documented in the README (development only; the compose file already contains the development database password and stays development-only after phase 2 moves secrets to `.env`).

### Order of work

1. Config and pure functions with unit tests.
2. Guard, decorators, request context; `/health` and Swagger public; all routes decorated; e2e suites switched to the test client.
3. `shapes:write` in `TripleService`.
4. Audit interceptor and PostgreSQL attribution.
5. OpenAPI, documentation, deprecation warning for `TRIPLE_MUTATION_TOKEN`.

Steps 1 and 2 ship together (the API is not usable with the guard but without configuration); 3 to 5 can be separate commits in the same pull request.

## Phase 2: database roles and transport security

### Separate owner and runtime roles

- `docker/postgres/initdb/20-onedb-api-role.sh` (new): creates role `onedb_api` with the password from `ONEDB_API_PASSWORD`, grants `CONNECT` on the database, `USAGE` on `public`, `SELECT, INSERT, UPDATE, DELETE` on the 16 OneDB tables and `USAGE, SELECT` on their sequences, and sets `ALTER DEFAULT PRIVILEGES FOR ROLE <owner>` so tables the owner adds later (the schema file is idempotent and may add columns, not tables, but the default privileges cost nothing) are covered. No `CREATE`, no ownership. The grants are also written as `sql/OneDB API Role.sql` so a deployment outside Docker can apply them; the init script runs that file. The file is idempotent, like `sql/OneDB Postgres.sql`: `CREATE ROLE` is guarded by a lookup in `pg_roles` inside a `DO` block, the password is taken from a `psql` variable (`-v api_password=...`), and the grants can be re-run. Consumers that run their own database init against the mounted `sql/` directory can therefore apply it on every start, which also gives the role to existing volumes without a manual step. A role is a cluster object, not a storage structure, so this stays within the storage constraint of `core-api-boundaries.md`.
- The `api` service in `docker-compose.yml` connects as `onedb_api`. The seed (`npm run seed`) only runs DML and keeps working under the runtime role.
- The owner role need not be a superuser. In the Docker stacks it is `POSTGRES_USER`, which the image makes a superuser; that is acceptable for development and test stacks, not for a deployment, where the owner is a plain role that owns the database and the API role has only the grants above.
- Tests keep connecting as the owner: `tests/onedb-test-db.ts` creates the database and applies the schema, which needs DDL. Documented in `AGENTS.md` under "Tests and the database".
- `README.md` documents the two roles and that production deployments apply `sql/OneDB Postgres.sql` from a migration step, never from the API process.

### TLS verification

- `DB_SSL_MODE`: `disable | require | verify-full`, default `disable`. `require` encrypts without verifying (the current `DB_SSL=true` behaviour), `verify-full` verifies the chain and host name. `DB_SSL_CA`: PEM content or a file path of the CA certificate, required for `verify-full` when the CA is not in the system store.
- `DB_SSL` stays as a deprecated alias for `require` for one release, with a startup warning.
- `DatabaseService` maps the mode to the `pg` `ssl` option: `false`, `{ rejectUnauthorized: false }`, or `{ rejectUnauthorized: true, ca }`.
- Unit test for the mapping; the e2e suites keep running without TLS.

### Secrets

- `docker-compose.yml` reads `POSTGRES_PASSWORD`, `ONEDB_API_PASSWORD` and `AUTH_CLIENTS` from the project `.env` with `${VAR:?}` so the stack fails fast when they are missing; `.env.example` documents them. `change-me` leaves the compose file.
- The README names the expectation for production: secrets from the orchestrator or a secret store, never from a file in the image or the repository. Managed identities (Azure, AWS IAM tokens) or client-certificate authentication are possible with `pg` and become relevant when PostgreSQL leaves the Docker stack; not planned now.

## Phase 3 (optional): identity provider for service clients

When the application APIs already run an OIDC provider, HD can accept JWTs from the client-credentials flow in the same `Authorization: Bearer` header: `AUTH_JWT_ISSUER`, `AUTH_JWT_AUDIENCE`, JWKS fetched from the issuer with caching, scopes read from the `scope` claim and `client_id` from `azp` or `client_id`. The guard tries the configured static clients first and falls back to JWT verification when the token has three dot-separated segments. Nothing else changes: the scope names, the audit line and the PostgreSQL attribution are the same. Rate limiting per client (`@nestjs/throttler` keyed on the client id) fits in the same guard chain and is worth adding when HD gets a client outside the trusted network.

## Coordination with consumers

Every application that uses HD is affected by phase 1 and 2, and the consumers follow HD's `main` closely: their CI clones it, and their Docker stacks build it from `main` or from a local working copy. A change that enforces authentication therefore reaches them on their next build, not on a release they pick. The consumers keep their own impact analysis and plan in their own repositories; HD records only the rules of the game.

Rules that HD commits to:

1. **Compatible in both directions.** A consumer that already sends `Authorization` works against an HD with and without phase 1; an HD with phase 1 ignores nothing a pre-phase-1 consumer sends except that it refuses requests without credentials. Consumers therefore send credentials first, HD enforces second.
2. **Phase 1 merges only after every known consumer confirms readiness.** The phase 1 pull request lists the consumers and their confirmation as a merge precondition. Readiness means: credentials on the consumer's `main` for every caller (the application API, installation and migration tooling, test scripts), its HD-facing test suite run green against the phase 1 branch, and its contract snapshot, when it keeps one, regenerated from that branch so it can merge on the same day.
3. **Contract changes are announced in the pull request.** The OpenAPI document changes in phase 1 (bearer scheme, deprecated header, scopes in operation descriptions) and when the deprecated header is removed. Consumers that generate a client from it need the branch before the merge.
4. **Deprecations last until the consumers have switched.** `TRIPLE_MUTATION_TOKEN`, `DB_SSL` and the `x-triple-mutation-token` header are removed in a separate pull request, after every known consumer has confirmed it no longer uses them, never in the pull request that introduces the replacement.
5. **Phase 2 is a consumer change too.** Consumers that run the schema in their own database init create the runtime role with HD's idempotent `sql/OneDB API Role.sql` and switch `DB_USER`; HD does not create the role from the API process. Existing volumes get the role from the same script on their next start.
6. **On a shared development machine, consumer stacks may build HD from this working copy.** Checking out a phase 1 branch here changes what those stacks run on their next rebuild. During the development of phase 1 the consumers' credentials must already be in place, or their stacks are rebuilt from `main` instead.
7. **HD's own `docker-compose.yml`, `Dockerfile` and `.env.example` reach no consumer.** Consumers build HD with their own Dockerfile and compose files, so every new variable in this plan is theirs to set. "Production" in this plan means `NODE_ENV=production`; a consumer whose HD image sets it cannot use `AUTH_DISABLED` and must configure clients before it runs an HD with phase 1.

What HD expects of a consumer, as the ADR requires, in generic terms:

- one client per caller, with the least scopes: a runtime client without `shapes:write` and `validation:audit`, a separate client for installation and migration tooling, a separate client for test scripts;
- a test that proves the runtime client needs no `shapes:write` (the full suite green with that client), which also covers HD's rule that a triple on an existing shape subject counts as a shape change;
- end-user authentication and authorization in the consumer, HD never exposed to browsers and no HD route proxied unchanged, recorded in the consumer's architecture documentation;
- secrets outside the repository, with fixed values only for disposable test stacks;
- a check on `authentication.mode` in `/health` where a stack script or test suite needs to know whether credentials are enforced.

## Out of scope

- Authorization of end users, roles, or any domain concept in HD (ADR 0001, decision 3).
- Per-tenant or per-namespace isolation inside one store (ADR 0001, option C).
- Row-level security or per-user database roles.
