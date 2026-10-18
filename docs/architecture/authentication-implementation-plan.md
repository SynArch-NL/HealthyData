# Authentication and authorization: implementation plan

Implements [ADR 0001](adr-0001-authentication-and-authorization.md). Three phases; each is one or two pull requests with its own commit note under `docs/commits/`. Phase 1 and 2 are independent of each other and can run in parallel; phase 3 is optional and waits for a consumer that needs it.

## Phase 1: client authentication, scopes and audit logging

### Configuration

New variables in `src/validation/env.schema.ts` and `.env.example`:

| Variable | Meaning |
| --- | --- |
| `AUTH_CLIENTS` | JSON array of clients: `[{"id":"ehr-api","secretHash":"<sha256 hex>","scopes":["triples:read","triples:write"]}]`. Parsed and validated by zod (unique ids, known scope names, 64-character hex hash). Default `[]`. |
| `AUTH_DISABLED` | `true` lets an empty `AUTH_CLIENTS` pass with every request treated as an anonymous client holding all scopes. Refused when `NODE_ENV=production`. Default `false`. |
| `TRIPLE_MUTATION_TOKEN` | Deprecated. When set, the header still grants `triples:transaction` and `shapes:write` on `POST /triples/transaction` for one release, and the API logs a deprecation warning at startup. Removed in the release after. |

`AUTH_CLIENTS` is JSON in one variable rather than one variable per field because the client list is small (one to three services per instance), zod validates the whole structure in one place, and no new variable is needed when a client is added. The secret itself never appears in the configuration: only its SHA-256 hash does, so a leaked configuration does not leak the credential. A helper script `scripts/hash-client-secret.ts` prints the hash of a secret read from stdin.

In production (`NODE_ENV=production`) the API refuses to start when `AUTH_CLIENTS` is empty and `AUTH_DISABLED` is not set, with the same `Invalid environment configuration` error path as other config errors.

### Credential format

`Authorization: Bearer <clientId>.<secret>`. The guard splits on the first `.`, looks up the client by id, hashes the secret with SHA-256 and compares the hash to the configured one with `timingSafeEqual`. Unknown id and wrong secret both answer `401` with `WWW-Authenticate: Bearer` and the same body, so the two cases are indistinguishable to the caller. A missing header answers `401` as well; a valid credential without the needed scope answers `403` with the missing scope in the message.

Bearer is chosen over a custom header because the same header carries a JWT in phase 3, so consumers do not change when HD moves to an identity provider.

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

### OpenAPI

`configureHttpApp` adds `.addBearerAuth()` to the `DocumentBuilder`, and every protected controller gets `@ApiBearerAuth()`. The `ApiHeader` for `x-triple-mutation-token` is marked deprecated. The description of each operation names its scope.

### Tests

- `tests/auth/client-credentials.spec.ts`: parsing, hashing, matching, timing-safe comparison on different lengths.
- `tests/auth/client-auth.guard.spec.ts`: public routes, missing header, unknown id, wrong secret, missing scope, correct scope; `AUTH_DISABLED` behaviour; production refusal in `parseEnv`.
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

- `docker/postgres/initdb/20-onedb-api-role.sh` (new): creates role `onedb_api` with the password from `ONEDB_API_PASSWORD`, grants `CONNECT` on the database, `USAGE` on `public`, `SELECT, INSERT, UPDATE, DELETE` on the 16 OneDB tables and `USAGE, SELECT` on their sequences, and sets `ALTER DEFAULT PRIVILEGES FOR ROLE <owner>` so tables the owner adds later (the schema file is idempotent and may add columns, not tables, but the default privileges cost nothing) are covered. No `CREATE`, no ownership. The grants are also written as `sql/OneDB API Role.sql` so a deployment outside Docker can apply them; the init script runs that file. A role is a cluster object, not a storage structure, so this stays within the storage constraint of `core-api-boundaries.md`.
- The `api` service in `docker-compose.yml` connects as `onedb_api`. The seed (`npm run seed`) only runs DML and keeps working under the runtime role.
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

## Out of scope

- Authorization of end users, roles, or any domain concept in HD (ADR 0001, decision 3).
- Per-tenant or per-namespace isolation inside one store (ADR 0001, option C).
- Row-level security or per-user database roles.
