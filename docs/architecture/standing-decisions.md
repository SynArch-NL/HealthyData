# Standing decisions

Decisions that are in force but were taken without a record of their own: in passing, in a commit, with the first version of a file, or by the owner on an issue. Each section states what holds and why, as far as a commit note, an ADR, an issue or the history of the repository records a reason; where none does, the section says so rather than supply one. The [decision index](README.md) links to every section.

## One validation lock for every validated write

Every validated write through the API, every dry run, every audit (`POST /validation/dataset`) and every legacy subject validation takes one PostgreSQL advisory lock, `pg_advisory_xact_lock(184702, 1)` (`validationLock` in `src/validation/shacl/core-dataset.ts`), before it writes and before the reads its validation relies on, and holds it until its transaction ends. SQL outside the API that writes must take the same lock (API layer, ["Validation API"](../api/api-layer.md#validation-api); [Erasing a stored value](../operations/erasing-values.md#4-erase-the-value)). The lock came with the first SHACL Core validation, on 2026-10-05.

Why: a write is validated against the dataset it leaves behind. Two writes that each conform alone can violate a shape together, and without the lock both could commit ([commit note](../commits/2026-11-25-validation-lock-guard.md), [#133](https://github.com/SynArch-NL/HealthyData/issues/133)).

What it costs: there is one lock per database, so the validated writes of every HD instance on that database run one at a time, each holding the lock for its whole transaction, its validation included, and an audit holds them back for its whole validation (API layer, ["Limits on waiting"](../api/api-layer.md#limits-on-waiting)). No record weighs this cost against another way to keep concurrent writes from violating the shapes together.

## Exact versions of the validation worker's packages

`package.json` pins the packages of the validation worker to one exact version each, not to a range: `shacl-engine`, `grapoi`, `@rdfjs/data-model`, `@rdfjs/dataset`, `@rdfjs/to-ntriples` and `ret`, which the worker imports, and `lodash` and `rdf-validation`, which `shacl-engine` loads. `n3` and `@types/n3`, with which the tests parse Turtle, are pinned the same way among the development dependencies. `shacl-engine`, the first two RDF/JS packages, `lodash`, `n3` and `@types/n3` have been exact since the first SHACL Core validation (2026-10-05), and each later change kept them so ([shacl-engine 1.1.3](../commits/2026-11-15-shacl-engine-1.1.3.md), [declared packages](../commits/2026-11-15-declared-packages.md), [`n3` 2](../commits/2026-11-18-zod-4-dotenv-18-n3-2.md)).

Why: recorded for four of them. `lodash` and `rdf-validation` pin the versions that `shacl-engine` resolves (AGENTS.md, ["Conventions"](../../AGENTS.md#conventions)), and `grapoi` is pinned at the version `shacl-engine` resolves so that both use one copy; `tests/package-dependencies.spec.ts` checks that `shacl-engine` resolves the root copies of the three. `@rdfjs/to-ntriples` is the version `shacl-engine` installs and writes the terms of its messages with, so that the messages keep their form ([commit note](../commits/2026-12-17-values-in-messages.md)). For the others the reason was not recorded.

## HD is built as CommonJS

`package.json` has no `"type": "module"`, and `tsc` compiles `src/` to CommonJS modules (`module` `node20` in `tsconfig.json`), as it has since the first version on 2026-04-13 (then with `module` `commonjs`). With `node20` a CommonJS module may import an ESM-only package, which Node 22 loads through `require` ([commit note](../commits/2026-11-18-typescript-7.md)). The validation worker imports the ESM-only `shacl-engine` the same way; until 2026-12-20 its code was an inline string, so that its imports stayed native ESM imports, and since #141 it is typed code of its own (AGENTS.md, ["SHACL validation"](../../AGENTS.md#shacl-validation-srcvalidationshacl)). NestJS 12 and `@nestjs/swagger` 12 are published as ESM only, and since [#156](https://github.com/SynArch-NL/HealthyData/issues/156) the build and `npm run dev` load them the same way, without a change to the build ([commit note](../commits/2026-12-23-nestjs-12.md)); under Vitest, SWC emits ES modules, which import them natively. Node loads an ES module through `require` only when neither it nor a module it imports uses top-level `await`: a release of such a package that used it would stop HD at startup (`ERR_REQUIRE_ASYNC_MODULE`). Of the checks, `npm run check:build`, `npm run smoke:tls` and the case of `tests/dto-validation-metadata.spec.ts` that runs under the runner of `npm run dev` would fail; the other tests would not.

Why HD is built as CommonJS was not recorded.

## Node 22 and PostgreSQL 16

HD runs on Node 22. `engines` in `package.json` is `^22.18.0`, the reference image builds and runs on `node:22-bookworm-slim`, and CI sets up Node 22; `tests/package-dependencies.spec.ts` checks that the three name the same major version. From 22.18.0 Node runs a TypeScript file as it is, which the check of the documents in CI relies on ([commit note](../commits/2026-12-17-documents-lists-and-mutations.md)). A deployment runs the version of `engines` (README, ["Running HD outside the development stack"](../../README.md#running-hd-outside-the-development-stack)). Node 22 has been the version of the `Dockerfile` since it was added on 2026-04-21.

PostgreSQL 16 (`postgres:16-alpine`) is the database of the Docker stack, since 2026-04-21, and of the tests in CI and the development commands in the README, since 2026-10-11. No other version is tested, and no document names a lowest or highest version of PostgreSQL that HD supports.

Why Node 22 and PostgreSQL 16 were chosen was not recorded.

## The SPARQL engine under `shacl-engine`

`shacl-engine` depends on a SPARQL engine, `@comunica/query-sparql-rdfjs-lite` with `@comunica/utils-bindings-factory`, for its SPARQL extension. HD does not use that extension: the worker refuses SPARQL constraints and loads no Comunica module ([commit note](../commits/2026-11-14-patch-updates.md)). npm installs the engine with HD's production dependencies all the same, so the reference image ships it and `npm audit --omit=dev` in CI covers it. On 2026-12-19, 372 of the 519 production packages in `package-lock.json` were there for these two dependencies only.

HD accepts them as installed; the reason was not recorded.

## Client secrets are hashed with SHA-256, without key stretching

`AUTH_CLIENTS` holds the lowercase hex SHA-256 of each client secret ([API layer, "Authentication, scopes and TLS"](../api/api-layer.md#authentication-scopes-and-tls)). HD hashes a presented secret the same way and compares it with each of the client's hashes in constant time, also for an unknown client ([commit note](../commits/2026-10-20-auth-phase-1-clients-scopes-tls.md)). No key-stretching function is applied. A generated secret is 32 random bytes (`scripts/hash-client-secret.ts`). The authentication plan named SHA-256 on 2026-10-18, and phase 1 built it on 2026-10-20; bearer secrets are the first phase of [ADR 0001](adr-0001-authentication-and-authorization.md), before client certificates.

Why the hash is not stretched was not recorded.

## The legacy triple input form stays

The triple routes take two input forms side by side: the legacy form, `type` with `value`, and the RDF term form, `term`, or `termType` with `datatype` or `language`. The API layer maps both to one internal `TripleCreateInput`, so the services do not see which form a client used ([API layer, "Triple input"](../api/api-layer.md#triple-input)). The legacy form is the one the triples API started with, on 2026-04-15; the RDF term form was added next to it the same day.

The OpenAPI description of the legacy `type` field calls it the field "for the existing API form" and says that for new clients the RDF term input is preferred (`src/api/triples/triples.contracts.ts`). No further reason why the legacy form stays was recorded. The legacy JSON shape routes are another matter: they stay for existing clients (API layer, ["Legacy JSON shape adapters"](../api/api-layer.md#legacy-json-shape-adapters)).

## No limit on failed authentication

HD answers every failed authentication with the same `401` and counts no failures: it neither slows down nor locks out a client id or an address after failed attempts. The authentication plan leaves rate limiting per client out of scope: it is worth adding when HD gets a client outside the trusted network, and it needs a design of its own, because the pre-parsing hook refuses unauthenticated requests before a per-client limit could count them ([Authentication plan, "Out of scope"](authentication-implementation-plan.md#out-of-scope); moved out of phase 3 on 2026-10-28). For a limit on failed attempts or a lockout, no reason was recorded.

## HD listens on every interface by default

`HOST`, the address HD listens on, defaults to `0.0.0.0`, every IPv4 interface (`src/config/env.schema.ts`); the development settings in `.env.example` set `127.0.0.1`. The owner decided on 2026-12-18 that this default stays ([#149](https://github.com/SynArch-NL/HealthyData/issues/149)): a container needs it, and TLS and authentication are on by default. `TLS_MODE` defaults to `required`, and HD does not start without a client in `AUTH_CLIENTS` unless `AUTH_DISABLED=true`; in production HD refuses `TLS_MODE=off` and `AUTH_DISABLED=true`.

## Versions of GitHub Actions and container images

The workflow (`.github/workflows/ci.yml`) names its actions by major tag, `actions/checkout@v7` and `actions/setup-node@v7`, which moves with each release of that major; it pins none by commit. The images of Node (`node:22-bookworm-slim`, in the `Dockerfile`) and PostgreSQL (`postgres:16-alpine`, in `docker-compose.yml` and the workflow) are named by major version, and so follow the updates within that major. The images of the certificate authority and its sidecars (`smallstep/step-ca:0.30.2`, `smallstep/step-cli:0.31.0`) and of ShellCheck (`koalaman/shellcheck:v0.11.0`, in the workflow) are named by exact version. No image is pinned by digest. Each has been named this way since it was added.

For ShellCheck the workflow records the reason: a pinned image is the same on every runner. For the others the reason was not recorded.

## The indexes of `Triples` stay for the paged subject reads

`Triples` keeps its indexes of `sql/OneDB Postgres.sql` for the paged reads of one subject (`GET /triples/subjects/:subjectValueListId` and its predicate route, which read `"subjectId" = $1 AND "id" > $2 ORDER BY "id" LIMIT $3`, the predicate route with `"predicateId"` as well, since [#151](https://github.com/SynArch-NL/HealthyData/issues/151)):
- no index on `("subjectId", "id")` is added;
- `idx_triples_subjectid` stays, although `uq_triples_subject_predicate_object` begins with `subjectId` too.

The owner decided this on 2026-12-19 ([#250](https://github.com/SynArch-NL/HealthyData/issues/250)). The question in that issue, whether an index is a persistent structure in the sense of ADR 0002, was not needed for it and was not decided.

Why: the measurement on [#250](https://github.com/SynArch-NL/HealthyData/issues/250) compared the three index sets on synthetic stores of 250,000 and 1,000,000 triples, on PostgreSQL 16.
- **An index on `("subjectId", "id")` in place of `idx_triples_subjectid`.** In the store of a million triples, it speeds up the slowest pages:
  - the first page of a large subject written late, and the last page of one written early: from about 50 ms to 0.2–1.5 ms;
  - the first page of a subject of 50,000 triples spread over the store: from 15 to 1.5 ms;
  - the worst case of the predicate route: from 54 to 0.3 ms.

  Middle pages, and the statements that take a list of subjects (`= ANY(...)`), stay about as they are. It costs no insert time, about 9% more WAL, and 19–27 MiB of index per million triples.
- **Dropping only `idx_triples_subjectid`** saves 11 MiB, but the read of a subject graph of 200,000 triples goes from 54 to 69 ms.
- **The known consumers** read subjects of at most about 1,800 triples. That is one page, and it takes a few milliseconds with any of the three sets.

What it costs: in a store of a million triples, such a page takes tens of milliseconds, because PostgreSQL scans the primary key and filters out the other subjects. Take it up again when a consumer reads subjects of more than one page (`TRIPLE_SUBJECT_PAGE_SIZE`), or when these reads show in its response times.

## The domain refuses a value with its own error

`src/domain` refuses a value that the RDF or XSD rules do not allow with `InvalidValueError` (`src/domain/invalid-value.error.ts`), a plain `Error`, and not with Nest's `BadRequestException`. `asHttpError` (`src/common/errors/http-error.util.ts`) turns it into the `400` with the same message and payload. Every place that tells the caller's errors from HD's by `HttpException` asks it first:
- the exception filter;
- `toHttpErrorSummary`, for the items of a batch;
- `DatabaseService.transaction()`, which otherwise answers an error that is not an `HttpException` with `500`;
- the mapper of a JSON shape's `in` values;
- the status of the audit line (`resolveStatusCode`), which records what the response has.

Chosen in [#143](https://github.com/SynArch-NL/HealthyData/issues/143), which asked for a recorded choice on Nest's exceptions in the domain.

Why:
- A domain free of Nest can be used where Nest is not loaded, such as the validation worker, which imports the RDF and XSD namespaces from it.
- The rule of the layers can refuse an import of `@nestjs/` from `src/domain` without listing exceptions.
- Keeping `BadRequestException` would have been the smaller change. It would also have kept the HTTP layer's status codes in the domain.
