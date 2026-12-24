# Trilibre

An open, generic triple store and API on PostgreSQL. It provides a generic backend API on top of the OneDB schema, without extending the storage model beyond the OneDB schema and what [ADR 0002](./docs/architecture/adr-0002-one-table-per-rdf-term-kind.md) allows.

The name is triple + libre: data set free from the application that wrote it. Until December 2026 the project was called HealthyData; its short name in the documents, the code and the settings is still HD. It stores RDF-like triples with typed values in OneDB, the PostgreSQL schema of [`sql/OneDB Postgres.sql`](./sql/OneDB%20Postgres.sql), and validates every write with SHACL Core. The [glossary](./docs/api/api-layer.md#glossary) defines the names that the documents use.

## Documents

Each topic has one home:

| Document | Holds |
| --- | --- |
| `README.md` (this file) | What HD is, its setup and development, its configuration, running HD and the Docker stack, and pointers to the other documents. |
| [docs/api/api-layer.md](./docs/api/api-layer.md) | The API contract: the routes and their scopes, the input and response conventions, writes, batches and transactions, validation and its reports, errors and statuses, the limits a client meets, and authentication as a client sees it. It also holds the glossary. |
| [docs/architecture/core-api-boundaries.md](./docs/architecture/core-api-boundaries.md) | What belongs in the core API and what falls outside it, and the OneDB tables in use. |
| [docs/architecture/incremental-validation.md](./docs/architecture/incremental-validation.md) | How incremental validation finds what a write can affect, and when it validates in full. |
| [docs/operations/](./docs/operations/) | The certificate authority and the certificates (`pki.md`), erasing a stored value, and the terms that an older HD stored outside the IRI rules. |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Issues, commit notes and the code style. |

Decisions are indexed in [docs/architecture/README.md](./docs/architecture/README.md); open work and open decisions are GitHub issues.

## Principles

- `Node.js + TypeScript`
- `NestJS` with `Fastify`
- `pg` for auditable SQL, without a heavy ORM
- `PostgreSQL`
- `OpenAPI/Swagger`
- Linux-friendly runtime and test choices

The API explicitly remains a service layer:

- no direct database exposure
- no extra storage tables beyond the OneDB schema and a typed value table or lookup table for a new RDF term kind or datatype ([ADR 0002](./docs/architecture/adr-0002-one-table-per-rdf-term-kind.md))
- no domain-specific dataset endpoints in the core API
- triples, typed values and validation are handled in code
- substantive RDF semantics remain primarily the responsibility of the application layer on top of this generic API

## Architecture

```text
src/
  api/                    HTTP controllers, DTOs and request mappers
  auth/                   client authentication, scopes and audit line
  common/                 exception filter, log text, HTTP error helpers and the request context
  config/                 the configuration: environment schema, clients and scopes, ConfigModule
  application/services/   health use case
  domain/                 the model of a triple and its values, RDF and XSD lexical helpers and parsers, without Nest or SQL
  infrastructure/db/      PostgreSQL connection and transactions
  infrastructure/files/   the watch on certificate files, for their reload
  infrastructure/tls/     the HTTPS listener's certificate and its reload
  infrastructure/onedb-values/   typed-value mapping, storage and reads
  infrastructure/onedb-triples/  triple orchestration (TripleService) and its SQL (TripleRepository)
  validation/             SHACL Core validation (validation/shacl, with the repositories of its reads) and class-validator rules of the DTOs
tests/
sql/
```

## Configuration

HD's settings are environment variables. `src/config/env.schema.ts` validates them, and HD does not start with a value it refuses: the log line reads `Invalid environment configuration: …`. `.env.example` holds the settings of `npm run dev` ([Development](#development)), not HD's defaults.

| Setting | What it sets |
| --- | --- |
| `NODE_ENV` | `development` and `test` allow the development switches: `TLS_MODE=off`, `AUTH_DISABLED=true`, a `DB_SSL_MODE` other than `verify-full`, and the development client's public secret. Without it, or with `production`, HD runs as production and refuses them ([ADR 0011](docs/architecture/adr-0011-fail-closed-without-node-env.md)). |
| `HOST`, `PORT` | HD listens on the address `HOST` (default `0.0.0.0`) and the port `PORT` (default `3000`). |
| `LOG_LEVEL` | The lowest level of HD's log: `error`, `warn`, `log` (the default), `debug` or `verbose`. |
| `AUTH_CLIENTS`, `AUTH_DISABLED` | The clients of HD, with their scopes and credentials, and the anonymous client of development and the tests: [Clients](#clients). |
| `AUDIT_LOG_READS` | `true` writes the audit line for reads too, not only for writes (default `false`; [API layer, "Authentication, scopes and TLS"](docs/api/api-layer.md#authentication-scopes-and-tls)). |
| `TLS_MODE`, `TLS_CERT_FILE`, `TLS_KEY_FILE`, `TLS_MIN_VERSION`, `TLS_CLIENT_CERT`, `TLS_CLIENT_CA_FILE` | HD's HTTPS listener and the client certificates it takes: [TLS](#tls). |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL_MODE`, `DB_SSL_CA`, `DB_SSL_CERT`, `DB_SSL_KEY`, `DB_SSL_SERVERNAME` | HD's connection to PostgreSQL: [Database connection](#database-connection). |
| `DB_POOL_MAX`, `DB_IDLE_TIMEOUT_MS` | The connections of HD's pool (at most `DB_POOL_MAX`, default `10`) and how long one may stay idle (default `10000` milliseconds; [API layer, "Limits on waiting"](docs/api/api-layer.md#limits-on-waiting)). |
| `DB_POOL_ACQUIRE_TIMEOUT_MS`, `DB_LOCK_TIMEOUT_MS`, `DB_STATEMENT_TIMEOUT_MS`, `HTTP_REQUEST_TIMEOUT_MS` | The limits on waiting: [API layer, "Limits on waiting"](docs/api/api-layer.md#limits-on-waiting). |
| `HTTP_BODY_LIMIT_BYTES`, `TRIPLE_BATCH_MAX_ITEMS`, `TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS`, `TRIPLE_TRANSACTION_MAX_INSERTS`, `TRIPLE_TRANSACTION_MAX_DELETES`, `TRIPLE_QUERY_MAX_OFFSET`, `TRIPLE_SUBJECT_PAGE_SIZE`, `VALIDATION_SHAPE_MAX_PROPERTIES`, `VALIDATION_SHAPE_MAX_IN_VALUES` | The size of a request body and the maxima of a request: [API layer, "Limits of a request"](docs/api/api-layer.md#limits-of-a-request). |
| `TRIPLE_SEARCH_MAX_PATTERNS`, `TRIPLE_SEARCH_MAX_OBJECTS` | The maxima of a subject search: [API layer, "Query input"](docs/api/api-layer.md#query-input). |
| `SHACL_MAX_DATA_TRIPLES`, `SHACL_MAX_PATH_EDGES`, `SHACL_MAX_SHAPE_VISITS`, `SHACL_MAX_HELD_RESULTS`, `SHACL_WORKER_MAX_OLD_GENERATION_MB` | The limits of a validation: [API layer, "Limits of a validation"](docs/api/api-layer.md#limits-of-a-validation). |
| `SHACL_MUTATION_TIMEOUT_MS`, `SHACL_AUDIT_TIMEOUT_MS` | The time limits of a validation in a write and in an audit: [API layer, "Limits on waiting"](docs/api/api-layer.md#limits-on-waiting). |
| `SHACL_MAX_REPORT_RESULTS` | The most results of one validation report: [API layer, "Validation reports"](docs/api/api-layer.md#validation-reports). |
| `SHACL_INCREMENTAL_VALIDATION` | `true` validates a write against what it can affect instead of the whole dataset (default `false`; [API layer, "Validation API"](docs/api/api-layer.md#validation-api), [docs/architecture/incremental-validation.md](docs/architecture/incremental-validation.md)). |

### Clients

`AUTH_CLIENTS` is a JSON array of clients, each with its id, its scopes, and the SHA-256 hashes of its secrets, the CN of its client certificate, or both; [API layer, "Authentication, scopes and TLS"](docs/api/api-layer.md#authentication-scopes-and-tls) describes the format, the scopes and `AUTH_DISABLED`. To create a client:

```bash
npx tsx scripts/hash-client-secret.ts < /dev/null              # new secret (line 1) and its hash (line 2)
printf '%s' "$SECRET" | npx tsx scripts/hash-client-secret.ts  # the hash of an existing secret (at least 32 characters)
```

The secret goes to the client only, the hash into `AUTH_CLIENTS`. `secretHashes` takes one to four hashes, so a secret can be rotated without downtime: add the hash of the new secret, switch the client to it, remove the old hash.

### TLS

| Variable | Meaning |
| --- | --- |
| `TLS_MODE` | `required` (default): HTTPS only. `off`: plain HTTP for `npm run dev` outside Docker and the tests; refused unless `NODE_ENV` is `development` or `test`. |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | The server certificate (leaf, then intermediates) and its key, PEM; required with `TLS_MODE=required`. HD watches them and serves a renewed certificate without a restart; a replacement it cannot load keeps the current certificate and is logged as an error. |
| `TLS_MIN_VERSION` | `TLSv1.2` (default) or `TLSv1.3`. |
| `TLS_CLIENT_CERT` | Client certificates (mutual TLS), with `TLS_MODE=required`: `off` (default), `optional` or `required`. [API layer, "Authentication, scopes and TLS"](docs/api/api-layer.md#authentication-scopes-and-tls) describes what each one does. `AUTH_DISABLED=true` cannot be combined with `required`. |
| `TLS_CLIENT_CA_FILE` | The root that client certificates must chain to (a file path, PEM); required unless `TLS_CLIENT_CERT=off`. HD watches it like the server certificate. |

Every log line that names a certificate gives its SHA-256 fingerprint in one form, lowercase hex without colons, as `step certificate fingerprint <file>` prints it: the audit lines; the listener's lines about HD's server certificate, after a renewal and when a replacement cannot be loaded; and the database's lines about HD's client certificate for PostgreSQL, at startup, after a renewal, when a replacement cannot be loaded and when HD cannot connect with the replaced files. Until 2026-12-20 the lines about HD's own certificates printed Node's `AB:CD:…` form.

### Database connection

| Variable | Meaning |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | The database and the role HD connects as. `DB_HOST`, `DB_NAME` and `DB_USER` are required, `DB_PORT` is `5432` by default, and `DB_PASSWORD` may be empty. |
| `DB_SSL_MODE` | `verify-full` (default): TLS, and PostgreSQL's certificate must chain to `DB_SSL_CA` and name `DB_HOST`. `require`: TLS without verifying the server. `disable`: no TLS, for a local PostgreSQL and the tests. `disable` and `require` are refused unless `NODE_ENV` is `development` or `test`. |
| `DB_SSL_CA` | The root that verifies PostgreSQL's certificate: PEM content or a file path. Required for `verify-full`. |
| `DB_SSL_CERT`, `DB_SSL_KEY` | File paths of HD's client certificate and key; when set, HD presents the certificate (with `require` and `verify-full`). Its CN is the database role (`DB_USER`, `onedb_api` in HD's stack), which PostgreSQL's `pg_hba` method `cert` compares; `DB_PASSWORD` may then be empty, and is still used with `scram-sha-256`. |
| `DB_SSL_SERVERNAME` | Optional name verified against PostgreSQL's certificate instead of `DB_HOST`. Takes effect only when `DB_HOST` is an IP address: node-postgres verifies a DNS name in `DB_HOST` itself. |

HD watches the certificate files: after a renewal, new work goes to a new connection pool once that pool has connected, and the previous pool ends when the queries and transactions running on it are done; a replacement that cannot be loaded or cannot connect keeps the current pool. `DB_PASSWORD` may stay set during a switch to `cert`; PostgreSQL then ignores it. HD connects as a role that reads rows, adds rows and deletes triples, and nothing else ([ADR 0008](docs/architecture/adr-0008-values-are-erased-by-the-database-owner.md)), `onedb_api` (`sql/OneDB API Role.sql`): it creates, alters, truncates and drops no table and only reads the datatype catalog `dataTypes`; the schema file is applied by the owner role `onedb_owner` (`sql/OneDB Owner Role.sql`) in a migration step, never by HD.

**Removed: `DB_SSL`** (2026-10-23). The boolean predecessor of `DB_SSL_MODE` (`true` meant `require`, `false` meant `disable`) was deprecated by phase 1b.1 and is gone. A non-empty `DB_SSL` stops HD at startup with `Invalid environment configuration: DB_SSL: removed: …`, also next to `DB_SSL_MODE`, so a forgotten value cannot silently change the connection's TLS; an empty one is ignored. Set `DB_SSL_MODE` instead. `TRIPLE_MUTATION_TOKEN` was removed the same way ([API layer, "Authentication, scopes and TLS"](docs/api/api-layer.md#authentication-scopes-and-tls)).

## Development

Install:

```bash
npm install
```

A database for the development server: `.env` from `.env.example` points at the database `onedb` as `onedb`/`change-me` on `127.0.0.1:5432`, without TLS. Outside the Docker stack, a PostgreSQL container gives it; apply the schema file, then the generic fixtures:

```bash
docker run -d --name hd-devdb -p 127.0.0.1:5432:5432 -e POSTGRES_USER=onedb -e POSTGRES_PASSWORD=change-me -e POSTGRES_DB=onedb postgres:16-alpine
until docker exec hd-devdb pg_isready -h 127.0.0.1 -U onedb >/dev/null; do sleep 1; done
docker exec -i hd-devdb psql -v ON_ERROR_STOP=1 -q -U onedb -d onedb < "sql/OneDB Postgres.sql"
npm run seed
```

Here HD connects as the container's bootstrap superuser, not as `onedb_api` as in the Docker stack. `docker stop hd-devdb` and `docker start hd-devdb` keep the data; `docker rm -f hd-devdb` removes it. After a pull, apply the schema file again: it is an idempotent migration.

Development server (`.env` from `.env.example`, which `npm run dev` needs and loads with Node's `--env-file`, `npm run seed` loads when it exists, and nothing else loads: `NODE_ENV=development`, without which HD runs as production and refuses the settings that follow ([ADR 0011](docs/architecture/adr-0011-fail-closed-without-node-env.md)); plain HTTP on `127.0.0.1` only with `TLS_MODE=off`, a database connection without TLS with `DB_SSL_MODE=disable`, and the development client `hd-dev` with every scope and the secret `development-only-secret-of-the-hd-dev-stack`, which is public and refused unless `NODE_ENV` is `development` or `test`; the warnings about `TLS_MODE=off`, `DB_SSL_MODE=disable` and the development client's public secret in the log are expected):

```bash
npm run dev
```

The Swagger UI is at `/docs` and the OpenAPI document at `/docs/openapi.json` ([API layer, "Swagger And OpenAPI"](docs/api/api-layer.md#swagger-and-openapi)).

Build, check that the build carries the decorator metadata DTO validation needs, and start it (as a deployment does: [Running HD outside the development stack](#running-hd-outside-the-development-stack)):

```bash
npm run build
npm run check:build
npm start
```

Typecheck:

```bash
npm run typecheck
```

Tests, unit and e2e, against a disposable PostgreSQL (`npm test` is the one test command; CI runs it too):

```bash
docker run -d --rm --name hd-testdb -p 127.0.0.1::5432 -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres postgres:16-alpine
until docker exec hd-testdb pg_isready -h 127.0.0.1 -U postgres >/dev/null; do sleep 1; done
DB_PORT=$(docker port hd-testdb 5432/tcp | head -1 | sed 's/.*://') npm test
docker stop hd-testdb
```

What the tests need:

- A PostgreSQL whose contents may be lost, and a superuser on it. The e2e suites create their database, apply the schema file, empty the OneDB tables, create the roles `onedb_owner` and `onedb_api` and hand the database to `onedb_owner`. That is also why they do not run inside the Docker stack, whose HD connects as `onedb_api`. Without `DB_*` they connect to `onedb_schema_test_codex` on `127.0.0.1:5432` as `postgres`/`postgres`, and create that database if it is missing.
- The `openssl` command: four spec files create test certificates with it.

The tests do not load `.env`, which holds the settings of `npm run dev`; set `DB_*` in the shell. The test database guard refuses every database but `onedb_schema_test_codex` before the suites connect, unless `TEST_DB_DISPOSABLE` names it (`DB_NAME=onedb_ci TEST_DB_DISPOSABLE=onedb_ci npm test`); see [Test bootstrap](#test-bootstrap).

Reload the generic fixtures:

```bash
npm run seed
```

Continuous integration:

- GitHub Actions (`.github/workflows/ci.yml`) runs on every pull request and on pushes to `main`.
- A pull request against `main` that only changes documentation (`docs/**` and Markdown files in the root) skips the tests and the TLS smoke test: the job `changes` classifies the changed files, renames under both names. For such a pull request that job checks the documents itself (`npm run check:documents`: links, anchors, named paths and scripts, and the lists of tables, settings and services), which the tests do otherwise. When the job fails, the tests run anyway, as a skipped required check counts as passed.
- It runs on the repository's configured runner: the Actions variable `CI_RUNS_ON` (one runner label), by default the self-hosted runner with the labels `self-hosted`, `Linux` and `X64`. A pull request from a fork goes to a GitHub-hosted runner, unless it changes the workflow, so this is no security boundary. On the self-hosted runner a job cannot install a system package, as it has no `sudo`.
- On Node 22 it runs `npm ci`, `npm run typecheck`, `npm run build`, `npm run check:build`, the full Vitest suite (`npm test`), `npm run check:format` (the form of the formatter, Biome), `npm run check:lint` (Biome's lint rules) and `npm audit`, which fails on an advisory of high or critical severity in the production dependencies.
- The e2e suites run against a disposable `postgres:16-alpine` service container; `DB_*` is set in the workflow, as there is no `.env` in CI, with `DB_SSL_MODE=disable` because the container has no CA. The container gets a free host port of Docker's choice on `127.0.0.1` only (`DB_PORT` on the test step), because the runner shares the host with other Docker stacks and the container's password is a fixed test value. The suites log in as a superuser for the bootstrap, and run HD's own statements as `onedb_api`, the role HD has in a stack.
- A second job, `tls-smoke`, writes a `.env` with development settings that the stack's HD must not load, gives the development client a secret of the job (`HD_AUTH_CLIENTS`, `HD_SMOKE_CREDENTIAL`), starts a disposable copy of the Docker stack (its own Compose project `hd-ci-<run>`, a free published port, `net-db` on `10.231.9.0/24` through `HD_NET_DB_SUBNET`), checks that its HD is the reference image (`node dist/src/main.js` as the container's first process, uid `1000`, `NODE_ENV=production`, no sources and no development dependencies), exports the CA's root and the development client's certificate, and runs `npm run smoke:tls` with client certificates `optional` (forced renewals of HD's certificate and of its database client certificate, the database checks inside HD's host group, the CA's refusal of a name outside its policy), then recreates HD with `required` and runs it again. Both runs write through HD as `onedb_api` (`HD_WRITE_CHECK=true`). The second time the certificate sidecars have started with certificates of a few minutes, and `npm run smoke:renewal` waits for the renewals by their own daemons ([docs/operations/pki.md](docs/operations/pki.md), "Testing renewal"). The stack is removed with its volumes afterwards, also when the job fails. Before the stack starts, the job checks the repository's shell scripts with ShellCheck, from a pinned image; locally: `git ls-files -z '*.sh' | xargs -0 docker run --rm --network none -v "$PWD:/mnt:ro" koalaman/shellcheck:v0.11.0`.

TLS smoke test against a running stack (`docker compose up` first, and the root and the client certificate copied out as in [Local Docker workflow](#local-docker-workflow)). `HD_SMOKE_CREDENTIAL` is required: `hd-dev.<secret>` with a secret of your own whose hash is in `HD_AUTH_CLIENTS` (the stack's HD refuses the public one):

```bash
HD_URL=https://localhost:3000 HD_CA_FILE=.pki/root_ca.crt HD_SMOKE_CREDENTIAL=hd-dev.<secret> \
  HD_CLIENT_CERT_FILE=.pki/hd-dev.crt HD_CLIENT_KEY_FILE=.pki/hd-dev.key \
  HD_RENEW_COMMAND="docker compose exec -T api-cert step ca renew --force /certs/tls.crt /certs/tls.key" \
  HD_DB_CHECK_COMMAND="docker compose run --rm --no-deps -T tools npx tsx scripts/smoke-db-tls.ts" \
  HD_DB_RENEW_COMMAND="docker compose exec -T api-db-cert step ca renew --force /certs/db-client.crt /certs/db-client.key" \
  npm run smoke:tls
```

It checks that the certificate chains to the root, that plain HTTP is not served, `/health` (`authentication.mode`, `tls.mode`, `tls.clientCertificates`, `tls.notAfter`, and `database.ssl` with `verify-full` and both certificates' expiry; `HD_DB_SSL_MODE` changes the expected mode, empty skips it), the identical `401` without and with a wrong credential, `200` with the credential, `400` from the `ValidationPipe` for a query field `TripleQueryDto` does not declare (in every mode; a `200` there means the stack's runner emits no decorator metadata), and, with client certificates (`HD_CLIENT_CERT_MODE`, default `optional` when `HD_CLIENT_CERT_FILE` is set): `200` with the certificate alone; under `optional` also with the certificate and the bearer credential, `401` for a certificate of another CA alone and `200` when a bearer credential accompanies it; under `required` the same `401` for the bearer credential alone and for a certificate of another CA. `HD_CA_POLICY_REFUSAL_COMMAND` holds commands, one per line, that ask the CA for names outside its policy, each of which must be refused (the commands in `.github/workflows/ci.yml`: a CN outside the list with an allowed SAN, and an allowed CN with a SAN outside the list). With `HD_RENEW_COMMAND` (or `HD_RENEW_WAIT_MS` to wait for the sidecar's own renewal), that new connections get the renewed certificate while a connection opened before keeps working. `HD_DB_CHECK_COMMAND` runs `scripts/smoke-db-tls.ts` inside HD's host group, where PostgreSQL is reachable, in the `tools` container (HD's image holds no scripts): with HD's own settings it connects over TLS with the client certificate (`pg_stat_ssl`), and it is refused without the client certificate, without the stack's root, with PostgreSQL's IP address as `DB_HOST` unless `DB_SSL_SERVERNAME` names the certificate, and without TLS. `HD_DB_RENEW_COMMAND` renews the database client certificate while requests that read the database keep running, and checks that `/health` reports the renewed certificate and that no request failed. `HD_WRITE_CHECK=true` also writes through every write route, each with data that a stored shape accepts and data that it refuses, and deletes its triples again; the client needs `triples:write`, `triples:transaction` and `shapes:write`, and the values stay in the value tables, so use it only on a stack whose data may change.

### Files in `sql/` and `scripts/`

| File | Used |
| --- | --- |
| `sql/OneDB Postgres.sql` | The schema: on an empty data volume, by the stack's `schema` service on every start, by the migration step of a deployment, by the bootstrap of the tests, and by hand on a development database ([Development](#development)) |
| `sql/OneDB Owner Role.sql`, `sql/OneDB API Role.sql` | The two database roles: on an empty data volume after the schema, by the bootstrap of the tests, and by hand on the database host of a deployment or on an existing volume ([docs/operations/pki.md](docs/operations/pki.md), "Database roles") |
| `sql/fixtures/*.sql` | The generic fixtures, by `npm run seed` (see [Generic fixtures](#generic-fixtures)) |
| `scripts/seed.ts` | `npm run seed`, which the stack's `tools` also runs on every start; needs `NODE_ENV=development` or `test` |
| `scripts/onedb-core-schema.ts` | The check that the database holds OneDB's core tables, for `seed.ts` and the bootstrap of the tests |
| `scripts/check-build-metadata.ts` | `npm run check:build`; with the next file the only scripts that are part of the build |
| `scripts/dto-validation-metadata.ts` | The check itself, for `check-build-metadata.ts` and `tests/dto-validation-metadata.spec.ts` |
| `scripts/smoke-tls.ts` | `npm run smoke:tls`; it makes its certificate of another CA with `tests/test-certificates.helper.ts`, so it runs from a checkout |
| `scripts/smoke-db-tls.ts` | The database checks of that smoke test, inside HD's host group (`HD_DB_CHECK_COMMAND`) |
| `scripts/smoke-renewal.ts` | `npm run smoke:renewal` |
| `scripts/hash-client-secret.ts` | By hand, for a client's secret and its hash ([Clients](#clients)) |
| `scripts/pki/*.sh` | By the containers of the stack ([docs/operations/pki.md](docs/operations/pki.md)) |

## Running HD outside the development stack

A deployment runs the build, not the development runner ([ADR 0010](docs/architecture/adr-0010-reference-production-image.md)). The repository's `Dockerfile` is the reference image: a consumer builds it from a checkout of HD (`docker build .`), and the Docker stack runs it.

- **Build:** `npm ci`, `npm run build` and `npm run check:build` in a build stage, then `npm prune --omit=dev`. The image holds the production dependencies and `dist/src`: no sources, scripts, fixtures, `.env` or development dependencies (`.dockerignore` lets only what the build needs reach the builder).
- **Start:** `node dist/src/main.js` (`npm start` runs the same), from the directory that holds `node_modules`. In the image Node is the container's first process, so Docker's stop signal reaches HD, which closes its listener and its connection pools and exits.
- **`NODE_ENV=production`:** set by the image, and HD runs as production without `NODE_ENV` too ([ADR 0011](docs/architecture/adr-0011-fail-closed-without-node-env.md)). A deployment must not set `development` or `test` (an `environment:` entry or `docker run -e`): they allow the development switches, which production refuses: `TLS_MODE=off`, `AUTH_DISABLED=true`, a `DB_SSL_MODE` other than `verify-full`, and the development client's public secret.
- **Settings:** from the environment only ([Configuration](#configuration)). HD loads no `.env`; only `npm run dev` and `npm run seed` do.
- **User:** `node`, uid:gid `1000:1000`, not root; the files of the image belong to root, so HD cannot change them. HD must be able to read the key files of its certificates (`TLS_KEY_FILE`, `DB_SSL_KEY`): the stack's certificate sidecars hand them to it with `CERT_OWNER=1000:1000` ([docs/operations/pki.md](docs/operations/pki.md)). The image runs under another user too, since its files are readable by all and HD writes nothing to disk: on a host where uid `1000` is someone's account, give HD a dedicated account with `docker run --user <uid>:<gid>` (Compose: `user:`), and hand the keys to that account.
- **Node version:** the one of `engines` in `package.json`, which is the image's.
- **Schema:** HD does not apply it. A migration step applies `sql/OneDB Postgres.sql` as the owner role before HD starts, on every update, as the stack's `schema` service does.
- **Seed:** none. `npm run seed` needs `NODE_ENV=development` or `test`: the generic fixtures are example data, written straight into the tables past SHACL validation. A development stack that wants them runs the seed under `development`, as the stack's `tools` service does.
- **After a crash:** HD exits on an error it cannot handle and on a configuration it refuses at startup. Any uncaught exception ends the process, as Node does by default; a transaction whose PostgreSQL connection ends is not one, it answers `503` `Database connection lost` ([API layer, "Error handling"](docs/api/api-layer.md#error-handling)). A supervisor starts it again: a container restart policy (`restart: unless-stopped`) or systemd; `npm run dev` starts it again only after a file changes.
- **Core dumps:** a validation that runs out of its heap aborts the validation worker's process ([ADR 0012](docs/architecture/adr-0012-validation-in-a-child-process.md)), so the Docker stack keeps no core dumps of HD's container (`ulimits: core: 0`): a core would hold the validated data. An installation that keeps core dumps does the same.
- **Several processes:** several HD processes may serve one database, as long as only HD writes the triples; the owner's erasure procedure ([docs/operations/erasing-values.md](docs/operations/erasing-values.md)) is the one exception. The validation lock serializes their validated writes ([API layer, "Limits on waiting"](docs/api/api-layer.md#limits-on-waiting)), and with incremental validation each process sees from a fingerprint of the stored shapes when another has changed them ([docs/architecture/incremental-validation.md](docs/architecture/incremental-validation.md#several-hd-processes-on-one-database)).
- **Health:** `GET /health` is public and answers `200` while PostgreSQL answers, `503` otherwise; the stack's health check calls it over HTTPS with the stack's root.

## Local Docker workflow

For a reproducible development start from a clean environment:

1. Set `CA_PROVISIONER_PASSWORD` and `POSTGRES_PASSWORD` in `.env` (see `.env.example`); Compose reads them from there and refuses to start without them. The stack's HD is configured by `docker-compose.yml` alone: it runs the reference image, which holds no `.env`, so the settings for `npm run dev`, such as `AUTH_DISABLED`, and the passwords stay out of HD's process; HD loads no `.env` in any case ([ADR 0011](docs/architecture/adr-0011-fail-closed-without-node-env.md)). Generate a value for each with:

```bash
openssl rand -hex 32
```

2. Start the stack:

```bash
docker compose up --build
```

3. Wait until the services are healthy:
   - `ca`: the stack's certificate authority (step-ca), with its data in the `step_ca_data` volume, under a certificate policy that allows exactly the names of this stack (`CA_POLICY_ALLOW_CN`, `CA_POLICY_ALLOW_DNS`, written into its `ca.json` by `scripts/pki/ca-entrypoint.sh` on every start), so the provisioner password alone cannot mint a certificate for another client
   - `ca-fingerprint`: writes the fingerprint of the CA's root certificate for the sidecars, which check the root against it, and exits
   - `postgres`: PostgreSQL with TLS; it publishes no port. It initializes the existing OneDB schema through `docker/postgres/initdb/10-onedb-schema.sh`, creates the roles `onedb_owner` (owner of the database and every table) and `onedb_api` (reads, adds rows and deletes triples) through `docker/postgres/initdb/20-onedb-roles.sh` with `sql/OneDB Owner Role.sql` and `sql/OneDB API Role.sql`, and writes a `pg_hba.conf` through `docker/postgres/initdb/30-pg-hba.sh` that accepts TCP connections only over TLS, only from `net-db`, and only for these two roles, each authenticated by its client certificate (method `cert`, no password). The image's bootstrap superuser `onedb` has no line over TCP: use `docker compose exec postgres psql -U onedb -d onedb` for administration. An existing data volume keeps the `pg_hba.conf` and the roles it has; `docs/operations/pki.md` ("PostgreSQL" and "Database roles") shows how to apply newer files to it.
   - `api`: HD's reference image ([Running HD outside the development stack](#running-hd-outside-the-development-stack)) on `https://localhost:3000` (`HD_PUBLISHED_PORT` in `.env` chooses another port). Compose builds it with `--build`, after every change to the working copy; without it, it starts the image it built before, and a stack from before the reference image then stops at once (`package.json` not found). It runs NestJS + Fastify on HTTPS with the certificate of `api-cert` (mounted at `/certs`, reloaded on every renewal without a restart), connected to PostgreSQL as `onedb_api` with `DB_SSL_MODE=verify-full` against `/certs/root_ca.crt` and the client certificate of `api-db-cert` (`/certs/db-client.crt`, CN `onedb_api`, moved to a new connection pool on every renewal) without a password. Both sidecars hand the key files to the image's user (`CERT_OWNER=1000:1000`). It asks its callers for client certificates of the stack's CA (`TLS_CLIENT_CA_FILE=/certs/root_ca.crt`). Its health check calls `/health` over HTTPS, without a client certificate, and verifies the certificate against `/certs/root_ca.crt`.
   - `tools`: HD's development tools, the build stage of the image with HD's settings and database certificate; seeds the generic fixtures idempotently with `npm run seed`, as `onedb_api` under `NODE_ENV=development` on every `up` and exits (`Exited (0)`); HD starts after it. `docker compose run --rm --no-deps tools <command>` runs another of HD's scripts in HD's host group
   - `schema`: the migration step; applies `sql/OneDB Postgres.sql` as `onedb_owner` on every `up`, with the client certificate of `schema-cert`, and exits (`Exited (0)`); HD starts after it. So a newer HD's schema reaches an existing volume; the role cannot create roles or databases.
   - `api-cert`, `api-db-cert`, `postgres-cert`, `schema-cert`: the certificate sidecars (HD's server certificate, HD's client certificate for PostgreSQL as `onedb_api`, PostgreSQL's server certificate, the schema step's client certificate as `onedb_owner`). Each fetches the root over the network, checks it against the CA's fingerprint, issues a 24-hour certificate and renews it.
   - `client-cert`: the client certificate of the development client `hd-dev`, in a host group of its own as any caller's, by a sidecar like the others

4. Export the stack's root certificate, which every caller on the machine trusts, and the development client's certificate and key, and test the generic API flow right away with the client certificate:

```bash
mkdir -p .pki && docker compose exec -T ca cat certs/root_ca.crt > .pki/root_ca.crt
docker compose exec -T client-cert cat /certs/hd-dev.crt > .pki/hd-dev.crt
(umask 077 && docker compose exec -T client-cert cat /certs/hd-dev.key > .pki/hd-dev.key)
curl --cacert .pki/root_ca.crt https://localhost:3000/health
curl --cacert .pki/root_ca.crt --cert .pki/hd-dev.crt --key .pki/hd-dev.key \
  "https://localhost:3000/triples?subjectType=uri&subjectValue=https://example.org/resources/observation-1"
```

   The copied certificate is valid for 24 hours; copy it again after that (the sidecar renews the one in its volume).
   The Swagger UI is at `https://localhost:3000/docs` (the browser does not know the stack's CA; import `.pki/root_ca.crt` or accept the warning for this development stack only).

   The stack's HD has one client, `hd-dev`, with every scope, authenticated by its client certificate (CN `hd-dev`). It has no secret: the stack's HD runs under `NODE_ENV=production`, which refuses the public development secret. For a bearer credential, set `HD_AUTH_CLIENTS` in `.env` (the `AUTH_CLIENTS` format) with the hash of a secret of your own (`npx tsx scripts/hash-client-secret.ts < /dev/null` prints a new secret and its hash), and run `docker compose up -d` again. The list replaces the stack's, so keep the certificate subject, or the certificate no longer authenticates: `HD_AUTH_CLIENTS=[{"id":"hd-dev","scopes":["triples:read","triples:write","triples:transaction","shapes:write","validation:read","validation:audit"],"secretHashes":["<hash>"],"certificateSubject":"hd-dev"}]`. The stack runs with `TLS_CLIENT_CERT=optional`; `HD_TLS_CLIENT_CERT=required` in `.env` leaves the certificate as the only credential.

5. Reset to a completely clean local state when needed (this also removes the CA):

```bash
docker compose down -v
```

The stack is laid out as if the CA, PostgreSQL and HD ran on separate hosts, which is phase 0 of the [authentication plan](docs/architecture/authentication-implementation-plan.md); [docs/operations/pki.md](docs/operations/pki.md) describes the pattern, which consuming applications copy for their own stacks. After the first start, pin the CA's fingerprint as `CA_FINGERPRINT` in `.env`; this prints it:

```bash
docker compose exec -T ca step certificate fingerprint certs/root_ca.crt
```

## Generic fixtures

The seed flow writes only to the OneDB tables that [docs/architecture/core-api-boundaries.md](docs/architecture/core-api-boundaries.md#onedb-schema-objects-in-use) lists: values, their `valueList` rows and triples.

The fixtures consist of:

- `sql/fixtures/20-generic-uri-values.sql`
- `sql/fixtures/30-generic-triples.sql`

`npm run seed` applies the files of that folder in the order of their names, which is what the number at the start is for: the triples use the values. They are idempotent and stay generic (the datatype catalog `dataTypes` comes from the schema file itself; HD's role `onedb_api` may only read it):

- generic URI values
- generic triples for development and testing

Screen models, use-case-specific compositions and domain-specific datasets are deliberately not seeded.

The value inserts use `ON CONFLICT DO NOTHING` without a conflict target, so they work with both the unique constraints and the exclusion constraints of the `dt*` tables. `tests/seed-fixtures.e2e-spec.ts` applies the fixtures twice against the test database and fails when a fixture stops matching `sql/OneDB Postgres.sql`.

## Quick generic API flow

After `docker compose up --build` you can walk through this flow right away:

1. Check health:

```bash
curl --cacert .pki/root_ca.crt https://localhost:3000/health
```

2. Read seeded generic triples with the development client's certificate:

```bash
HD_AUTH=(--cert .pki/hd-dev.crt --key .pki/hd-dev.key)
curl --cacert .pki/root_ca.crt "${HD_AUTH[@]}" "https://localhost:3000/triples?subjectType=uri&subjectValue=https://example.org/resources/observation-1"
```

3. Write a new generic triple:

```bash
curl --cacert .pki/root_ca.crt -X POST https://localhost:3000/triples \
  "${HD_AUTH[@]}" \
  -H "Content-Type: application/json" \
  -d '{
    "subject": { "type": "uri", "value": "https://example.org/resources/observation-demo" },
    "predicate": { "type": "uri", "value": "https://example.org/predicates/status" },
    "object": { "type": "string", "value": "review" }
  }'
```

## Test bootstrap

The e2e tests stay Linux- and CI-friendly:

- they use only PostgreSQL and the schema file from `sql/`
- they apply the schema idempotently
- they reset only the mutable OneDB tables between tests
- they rely exclusively on `dataTypes`, `valueList`, `Triples` and the active `dt*` tables with their lookup tables

They run over `app.inject()` without a socket: `tests/test-app.helper.ts` starts HD's application for them, `tests/auth/test-client.helper.ts` sets `TLS_MODE=off` and an all-scope test client whatever the environment says, and the suites send its bearer credential. It also sets `DB_SSL_MODE=disable` unless `DB_SSL_MODE` is set, and drops a `DB_SSL` left in the environment; the test bootstrap's own connection uses the same TLS settings as HD (`src/infrastructure/db/pg-ssl-options.ts`), so `DB_SSL_MODE` and the other `DB_SSL_*` variables apply to it as they do to HD.

The tests do not load `.env`: `DB_*` come from the shell or from the defaults in `tests/onedb-test-db.ts` (`onedb_schema_test_codex` on `127.0.0.1:5432` as `postgres`/`postgres`; the database is created if it is missing). Run them only against a disposable database: the bootstrap of every suite that needs PostgreSQL creates the roles `onedb_owner` and `onedb_api` and hands the database to `onedb_owner`, and the suites empty the OneDB tables. The test database guard (`assertDisposableTestDatabase` in `tests/onedb-test-db.ts`) enforces that: every e2e suite stops before its first connection when `DB_NAME` is not `onedb_schema_test_codex` and `TEST_DB_DISPOSABLE` does not name it, and the bootstrap checks the database a connection is on (`current_database()`) again before it applies the schema and before it empties the tables. Without a reachable PostgreSQL every e2e suite that needs it fails; only `tests/health.e2e-spec.ts` runs without it.

## Licence

Copyright (C) 2026 SynArch

Trilibre is free software, licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`); the text is in [`LICENSE`](./LICENSE). Whoever offers a modified version to users over a network has to offer them its source. The decision is [ADR 0007](docs/architecture/adr-0007-agpl-3-0-only.md).
