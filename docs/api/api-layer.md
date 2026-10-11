# API Layer Description

This document describes the public API layer of the HealthyData OneDB Core API. It is intended as a technical starting point for other projects that want to connect to this backend or reuse the same setup.

For the position of the core API within the overall architecture, [docs/architecture/core-api-boundaries.md](../architecture/core-api-boundaries.md) remains authoritative. This document zooms in on the HTTP layer, the contracts, the request flow and the integration agreements for consuming software.

## Role Of This Document

| Document | Purpose |
| --- | --- |
| `README.md` | entry point: project goal, setup, local run, test flow, overall API context |
| `docs/api/api-layer.md` | in-depth description of the API layer for software development and integration |
| `docs/architecture/core-api-boundaries.md` | architectural boundaries: what does and does not belong in the generic core API |

This keeps `README.md` compact enough for onboarding, while this page is the more stable reference for teams that build clients, adapters or higher-level services.

## Purpose Of The API Layer

The API layer offers a generic HTTP shell on top of the internal triple and validation logic. The layer:

- publishes stable HTTP routes
- validates request input early
- translates input into internal use-case input
- keeps HTTP details out of repository and storage code
- returns responses in a uniform contract shape

The API layer is explicitly not the place where domain-specific screen models, datasets or workflow endpoints arise. The public contracts stay semantically neutral and revolve around triples, typed values and shape validation.

## Place In The Codebase

The API layer lives in [`src/api`](../../src/api/) and is split per endpoint family:

- [`src/api/health`](../../src/api/health/) for technical availability
- [`src/api/triples`](../../src/api/triples/) for generic triple write/read contracts
- [`src/api/validation`](../../src/api/validation/) for SHACL validation capabilities, the dataset audit and the legacy subject validation and shape inspection

From top to bottom the structure is:

| Layer | Responsibility | Main location |
| --- | --- | --- |
| HTTP API | routes, DTOs, Swagger decorators, request mapping | `src/api/**` |
| Orchestration | triple writes and reads (`TripleService`), SHACL validation (`CoreValidationService`), health | `src/infrastructure/onedb-triples`, `src/validation/shacl`, `src/application/services` |
| Infrastructure | SQL, database transactions, OneDB repositories, value storage | `src/infrastructure/**` |

## Modules And Routing

The root module imports three API modules through [`src/app.module.ts`](../../src/app.module.ts):

- `HealthModule`
- `TriplesModule`
- `ValidationApiModule`

Public route groups:

| Route group | Purpose |
| --- | --- |
| `GET /health` | simple health check of the service |
| `POST /triples` | generic storage of a single triple |
| `POST /triples/batch` | batch write, with `all-or-nothing` or `best-effort` |
| `POST /triples/transaction` | deleting and inserting exact triples atomically, with a dry run and an optimistic state hash; requires the `x-triple-mutation-token` header |
| `GET /triples` | generic query on triples through IDs, semantic filters and pagination |
| `GET /triples/:tripleId` | reading a specific triple |
| `GET /triples/subjects/:subjectValueListId` | expanded triples for exactly one subject |
| `GET /triples/subjects/:subjectValueListId/predicates/:predicateValueListId` | expanded triples for exactly one subject-predicate combination |
| `POST /triples/subjects/search` | subjects that match all given predicate/object patterns, each with its complete expanded graph |
| `GET /validation/capabilities` | validation engine, profile, `incrementalValidation` and runtime limits |
| `POST /validation/dataset` | full, non-mutating SHACL audit of the stored dataset |
| `POST /validation/subjects/:subjectValueListId` | legacy: validating a subject against a JSON shape in the request |
| `POST /validation/subjects/:subjectValueListId/resolved` | legacy: the results of a full validation for one subject |
| `GET /validation/subjects/:subjectValueListId/shapes` | legacy: summaries of the stored shapes that target a subject |

## Request Flow

Every request broadly goes through the same chain:

1. Routing to a controller in `src/api/**`.
2. DTO validation through the global `ValidationPipe`.
3. Any conversion of HTTP input into internal input models in a request mapper.
4. Orchestration in a service.
5. Persistent reads/writes through infrastructure services and repositories.
6. Serialization to response DTOs.
7. Uniform error translation through the global exception filter.

In concrete terms:

- controllers deal with HTTP behavior, not with SQL
- request mappers handle API-specific input variants
- services guard transactions, validation and consistent read-back
- repositories and storage services know the OneDB schema

## Input Conventions

### Triple input

The triple API supports two input forms side by side:

1. Legacy fields: `type` + `value`
2. RDF-oriented input: `term`, or `termType` + optionally `datatype`

Legacy example:

```json
{
  "subject": { "type": "uri", "value": "https://example.org/Patient/55" },
  "predicate": { "type": "uri", "value": "https://example.org/openEHR/value" },
  "object": { "type": "boolean", "value": true }
}
```

More RDF-oriented example:

```json
{
  "subject": { "term": "<https://example.org/Observation/77>" },
  "predicate": { "term": "<https://example.org/openEHR/value>" },
  "object": { "term": "\"13:45:00\"^^xsd:time" }
}
```

The API layer normalizes both forms into an internal `TripleCreateInput`, so the underlying services do not need to know which HTTP form the client used.

### Query input

`GET /triples` supports three filter styles:

- exact `Triple.id`
- exact `valueList.id` for subject, predicate or object
- semantic filters such as `subjectType + subjectValue`

Key rules:

- `subjectType` and `subjectValue` must be supplied together
- the same applies to `predicateType + predicateValue` and `objectType + objectValue`
- `cursor` and `offset` are mutually exclusive
- `limit` is between `1` and `1000`; without `limit` a page contains `50` triples
- `POST /triples/subjects/search` paginates the same way with `cursor` and `limit` (between `1` and `1000`, default `50`); there `limit` counts subjects, each with all of its triples
- `includeMetadata=false` makes collection reads lighter

## Response Conventions

The triple responses use an expanded form. Besides IDs, the subject, predicate and object are returned as expanded values with:

- `valueListId`
- `dataTypeId`
- `dataType`
- `rawValue`
- optionally `rdfTermType`
- optionally `rdfDatatype`
- optionally `rdfTerm`

This form matters for higher-level projects, because:

- the IDs can be used for follow-up calls
- `rawValue` can be used for business logic
- the RDF metadata can be used for semantic processing
- `includeMetadata=false` remains available for lighter read flows

## Write Behavior Of `POST /triples`

Functionally, the write flow is:

1. The API input is validated and mapped.
2. The service opens a transaction and takes the validation lock, which serializes all validated writes.
3. It stores subject, predicate and object through the correct `dt*` table and `valueList`, reusing existing values.
4. Then the actual `Triples` record is written, plus annotation triples when OneDB storage would otherwise lose the RDF term kind or datatype of the object.
5. The result is validated with SHACL Core against the stored shapes: the complete dataset, or with `SHACL_INCREMENTAL_VALIDATION=true` only what the write can affect. A violation returns `400` and rolls back the transaction.
6. After the commit, the newly written triple is read back and returned in expanded form.

This way clients immediately get back the final storage result, including generated IDs and semantic metadata.

## Batch Behavior Of `POST /triples/batch`

The API layer supports two explicit modes:

- `all-or-nothing`
- `best-effort`

Meaning:

- `all-or-nothing`: the whole batch is written in one transaction and validated once before the commit; an error in input, storage or validation rolls back the whole batch
- `best-effort`: each item is written and validated in its own transaction, like a single `POST /triples`, and errors are reported per item

For other projects this is an important integration point. Those who need strict consistency choose `all-or-nothing`; those who accept partial success in import flows choose `best-effort`.

The number of triples per batch is limited only by the request body limit (`HTTP_BODY_LIMIT_BYTES`) and the validation limits. Storage passes values, valueList rows and triples as one array parameter per column, so PostgreSQL's limit of 65,535 parameters per statement is not a batch limit.

By default, batch writes return the expanded triple for each successful input. A client that only needs the transaction count can send `includeItems: false`. Successful triple projections are then neither built nor returned; `total`, `succeeded` and `failed` always remain available. In `best-effort`, error items remain available, so partial failures stay traceable. The field is optional and defaults to `true`, which keeps existing clients compatible.

## Exact Replacement With `POST /triples/transaction`

`POST /triples/transaction` deletes exact triples by ID and inserts new ones in one transaction: `{deleteTripleIds, insert, expectedStateHash, dryRun}`. It is meant for managing data and shapes, and requires the `x-triple-mutation-token` header to match `TRIPLE_MUTATION_TOKEN`; without that configuration the route answers `403`.

1. Send the change with `dryRun: true`. The response contains `expectedStateHash` (a SHA-256 of the exact graphs of all affected subjects), the counts and the validation report of the intended end state. Nothing is written.
2. Send the same change with `dryRun: false` and that hash. If an ID to delete is missing or duplicated, or the affected graphs have changed since the dry run, the route answers `409`. A violation answers `400` and rolls back the whole transaction.

Only the designated triples and their annotation triples are deleted; shared values and other graphs stay.

## Validation API

Writes are validated with SHACL Core (`shacl-engine`) against shapes that are stored as triples in the same store; see the README for the supported constructs and how to store shapes. The validation routes are:

- `GET /validation/capabilities`: the engine, the profile, the unsupported features, whether incremental validation is on, and the limits (`mutationTimeoutMs`, `auditTimeoutMs`, `maxDataTriples`, `workerMaxOldGenerationMb`).
- `POST /validation/dataset`: validates the complete stored dataset without changing anything. Use it after SQL writes outside the API, or to check a dataset that predates a shape change.

Validation reports contain `valid`, `errors` and `warnings` (`shapeId`, `subject`, `path`, `message`, `focusNode`, `sourceShape`, `constraintComponent`, `severity` and nested `details`) and `appliedShapeIds`. Only results with severity Violation block a write.

The routes under `/validation/subjects/:subjectValueListId` are legacy adapters to the same engine. Their JSON shape format can only express `sh:targetClass`, `sh:path`, `sh:class`, `sh:nodeKind`, `sh:datatype`, `sh:in`, `sh:minCount` and `sh:maxCount`, and the shape summaries they return are not the validation source.

## Cross-cutting Behavior

### DTO validation

The application uses a global `ValidationPipe` with:

- `transform: true`
- `whitelist: true`
- `forbidNonWhitelisted: true`

Consequences for clients:

- known query and body fields are converted to their types
- unknown fields are rejected
- invalid input is returned early as `400 Bad Request`

The pipe finds the DTO of a route through decorator metadata. The `tsc` build (`npm run build`, `npm start`), `npm run dev` (`@swc-node/register`) and the tests (SWC through `unplugin-swc`) all emit it, so the same rules apply everywhere. An invalid DTO is rejected before a request mapper runs; the e2e test `rejects invalid DTOs in the global ValidationPipe before a request mapper runs` and `tests/dto-validation-metadata.spec.ts` guard this.

The request mappers still check what matters, such as the page limit, as a second line. They turn `limit: null`, which `@IsOptional()` lets through, into the default page, and stay correct for a caller without the pipe.

### Error handling

The global exception filter translates errors into a uniform payload with, among others:

- `statusCode`
- `message`
- `method`
- `path`
- `timestamp`

The status codes clients should handle:

| Status | Meaning |
| --- | --- |
| `400` | invalid input, a SHACL violation (`errors`, `appliedShapeIds`) or an invalid shapes graph (`code: InvalidShapesGraph`) |
| `403` | `POST /triples/transaction` without a valid `x-triple-mutation-token` |
| `404` | a triple or `valueList` record that does not exist |
| `409` | `POST /triples/transaction` with missing or duplicated delete IDs, or a stale `expectedStateHash` |
| `413` | a request body above `HTTP_BODY_LIMIT_BYTES` |
| `503` | validation could not complete (`code`: `ValidationEngineFailure`, `ValidationTimeout` or `ValidationResourceLimit`); nothing is written |

Validation errors can also return extra fields such as `errors` and `appliedShapeIds`. An error with a machine-readable reason returns it in `code`, possibly with `retryable`; this lets clients distinguish, for example, an exceeded triple limit (`ValidationResourceLimit`) from a validation timeout (`ValidationTimeout`) without relying on the message text. For client software this is the recommended error shape to integrate against.

### Swagger And OpenAPI

The API layer publishes its contract through Swagger:

- UI: `/docs`
- JSON: `/docs/openapi.json`

Other projects can use this OpenAPI description for:

- client generation
- contract testing
- mock servers
- documentation in integration portals

## Guidelines For Reuse In Other Projects

When this API serves as the basis for other software, these are the main design agreements to keep:

- keep the public routes generic and triple-oriented
- place domain-specific interpretation above the core API, not inside it
- let controllers manage only HTTP contracts and mapping
- centralize input normalization in request mappers
- keep storage details in infrastructure services and repositories
- use the same error shape and OpenAPI publication as the contract for clients

## Recommended Relationship To `README.md`

The best relationship in this repository is:

- `README.md` remains the short entry point for new developers
- `docs/api/api-layer.md` becomes the substantive reference for client builders and integrations
- `docs/architecture/core-api-boundaries.md` remains the source for architectural boundaries and scope control

In practice this means that `README.md` should refer to this page, but should not fully duplicate the endpoint and flow description. That keeps the README overview readable, while this page is stable enough to serve as a reference.
