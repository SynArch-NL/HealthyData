# HealthyData OneDB API MVP

This project provides a generic backend API on top of a OneDB-based EHR concept, with PostgreSQL as the database and without extending the storage model beyond the existing OneDB schema.

## Principles

- `Node.js + TypeScript`
- `NestJS` with `Fastify`
- `pg` for auditable SQL, without a heavy ORM
- `PostgreSQL`
- `OpenAPI/Swagger`
- Linux-friendly runtime and test choices

The API explicitly remains a service layer:

- no direct database exposure
- no extra storage tables beyond the OneDB schema
- no domain-specific dataset endpoints in the core API
- triples, typed values and validation are handled in code
- substantive RDF semantics remain primarily the responsibility of the application layer on top of this generic API

## Architecture

```text
src/
  api/                    HTTP controllers and DTOs
  application/services/   use-case services
  infrastructure/db/      PostgreSQL connection and explicit SQL
  infrastructure/onedb-values/
  infrastructure/onedb-triples/
  validation/             environment validation and pragmatic SHACL validation
tests/
sql/
```

The architectural boundaries of the generic core API are described explicitly in [docs/architecture/core-api-boundaries.md](./docs/architecture/core-api-boundaries.md).

For a written description of the public API layer, the request flow and the integration agreements for other projects, see [docs/api/api-layer.md](./docs/api/api-layer.md). The README remains the entry point; the API description is the in-depth reference.

## OneDB schema

The source of truth is [`sql/OneDB Postgres.sql`](./sql/OneDB%20Postgres.sql).

Persistent schema objects in use:

- `dataTypes`
- `valueList`
- `Triples`
- `dtShort`
- `dtInt`
- `dtLong`
- `dtDecimal`
- `dtInteger`
- `dtFloat`
- `dtDouble`
- `dtDate`
- `dtTime`
- `dtDateTime`
- `dtString`
- `dtBoolean`
- `dtBinary`

The core API adds no storage structures. New logic is handled in services, mapping and validation.

Each value is stored once per `dt*` table and reused. Fixed-size values are unique through a btree constraint (`uq_<table>_value`). Variable-length values (`dtDecimal`, `dtInteger`, `dtString`, `dtBinary`) are unique through an exclusion constraint over a hash index (`ex_<table>_value`): a btree index entry in PostgreSQL is limited to 2704 bytes, which caused longer texts and binary values to be rejected with `500`. A hash index stores only a hash code and compares the values themselves, so long values are now limited only by the request body limit. Re-applying the schema converts existing databases; the values are preserved.

## Typed values

The typed-value layer always writes through:

1. the correct `dt*` table
2. `valueList(dataTypeId, valueId)`
3. optionally `Triples`, when the value is part of a triple

### Mapping

| API/RDF input | `dataTypeId` | Table |
| --- | ---: | --- |
| `short` / `xsd:short` | `1` | `dtShort` |
| `int` / `xsd:int` | `2` | `dtInt` |
| `long` / `xsd:long` | `3` | `dtLong` |
| `decimal`, `numeric`, `xsd:decimal` | `4` | `dtDecimal` |
| `integer` / `xsd:integer` | `5` | `dtInteger` |
| `float` / `xsd:float` | `6` | `dtFloat` |
| `double` / `xsd:double` | `7` | `dtDouble` |
| `date` / `xsd:date` | `8` | `dtDate` |
| `time` / `xsd:time` | `9` | `dtTime` |
| `dateTime` / `xsd:dateTime` | `10` | `dtDateTime` |
| `string`, `uri`, `xsd:string`, `xsd:anyURI` | `11` | `dtString` |
| `boolean` / `xsd:boolean` | `12` | `dtBoolean` |
| `hexBinary` / `xsd:hexBinary` | `13` | `dtBinary` |

Key choices:

- `integer` no longer routes to the smallest fitting integer table; explicit `short`, `int` and `long` now exist alongside `integer`.
- `decimal` and legacy `numeric` both land in `dtDecimal`.
- `string` and `uri` share `dtString`; applications can model any additional semantic conventions as triples themselves.
- `dateTime` is normalized to UTC before the value is stored in `dtDateTime`.
- `time` is stored without a time zone, matching `time` in PostgreSQL.

## Generic triples

The core API deliberately exposes triples only through generic routes:

- `POST /triples`
- `GET /triples`
- `GET /triples/:tripleId`
- `GET /triples/subjects/:subjectValueListId`
- `GET /triples/subjects/:subjectValueListId/predicates/:predicateValueListId`

The HTTP request body limit is configurable through `HTTP_BODY_LIMIT_BYTES` (default `8388608`, i.e. 8 MiB; at most 64 MiB). It applies to all routes, including the transactional `POST /triples/batch`; a body above the configured limit returns `413` before any processing or storage starts.

All triple storage uses only:

- `Triples`
- `valueList`
- `dataTypes`
- the existing `dt*` tables

`subjectId`, `predicateId` and `objectId` always refer to `valueList.id`.

## SHACL Core validation

The production write path runs `shacl-engine@1.1.2` directly on RDF from
OneDB. A single snapshot contains the data and the stored shapes, including RDF lists,
nested shapes, logical combinations, Core targets, property paths and
`rdfs:subClassOf` semantics. There is no schema registry, extra table or default
domain content. Install a complete shape set in one atomic batch.

Single writes and both batch modes validate the complete resulting graph,
including indirectly affected resources. With `SHACL_INCREMENTAL_VALIDATION=true` a
write validates only the focus nodes whose verdict the write can change, together with
everything their validation reads; a write that touches the shapes still validates in full
(see `docs/architecture/incremental-validation.md`). It is off by default. All-or-nothing commits everything or nothing;
best-effort judges each individual write as its own transaction.
A PostgreSQL transaction lock serializes these writes. Direct SQL writes
outside the API must respect the same lock; they are not covered by API validation.

New routes:

- `GET /validation/capabilities`: engine, supported profile, `incrementalValidation` and runtime limits (`limits`: `mutationTimeoutMs`, `auditTimeoutMs`, `maxDataTriples` and `workerMaxOldGenerationMb`).
- `POST /validation/dataset`: full, non-mutating audit.
- `POST /triples/transaction`: `{deleteTripleIds, insert, expectedStateHash, dryRun}`.
  Protected by `x-triple-mutation-token` and `TRIPLE_MUTATION_TOKEN`; closed
  when unconfigured. Start with `dryRun: true`: the response contains the
  SHA-256 hash of the exactly affected subject graphs, counts and the validation report.
  Use that hash for the commit. Missing delete IDs or a stale hash
  return 409. A commit writes within the transaction and then validates
  the dataset as written once; a violation returns 400 and rolls back the whole
  transaction. A dry run validates the intended end state in memory. Only exactly designated triples and their internal RDF annotations are
  deleted; shared values and other graphs are preserved.

The existing subject routes remain adapters. JSON shapes are a legacy
input format; complete Core shapes are stored as RDF. The GET shapes route
keeps the legacy summaries and, with `includeGraph=true`, also returns the complete
`shapeTriples`; the summaries are not the validation source.
Reports keep `errors`, `shapeId`, `subject`, `path` and `message`, with
`focusNode`, `sourceShape`, `constraintComponent`, `severity` and nested `details`.
Only Violation blocks; Warning/Info are listed separately in `warnings`.

SPARQL, scripts, AF, imports and recursive shapes are rejected.
`InvalidShapesGraph` (400) distinguishes schema errors from data violations.
Worker errors, timeouts and the triple limit return recognizable 503 codes and a rollback,
never a bypass. The error response carries the code in `code` (`ValidationEngineFailure`,
`ValidationTimeout`, `ValidationResourceLimit`) and `retryable`. The worker caches compiled shapes by content hash, never data.
Defaults: 30 seconds of engine execution per mutation, 5 minutes for an audit,
250,000 stored triples and a worker heap limit of 512 MiB.
All four are configurable through the SHACL environment variables; the heap through
`SHACL_WORKER_MAX_OLD_GENERATION_MB`. A validation holds the whole dataset in the
worker's memory. With 512 MiB it fills up at around 160,000 triples, so a
higher `SHACL_MAX_DATA_TRIPLES` needs a larger heap.
`GET /validation/capabilities` reports all four under `limits`
(`workerMaxOldGenerationMb` for the heap).

Storage limits remain: no native blank nodes or language tags, no
arbitrary literal datatypes, and OneDB may normalize numeric/date lexical
forms. Skolemized RDF lists and path nodes are treated as structural
blank nodes in the adapter. Existing RDF component annotations are
read; new writes store them when primitive storage would lose the RDF term kind or
the datatype. Legacy semantics that were not preserved cannot be
reconstructed afterwards. Shapes must follow the concrete storage contract.

## Historical SHACL subset (legacy adapters)

The description below documents the older JSON/summary adapters; it
does **not** define the production validation behavior, which is described above.

The backend contains a separate validation layer for a pragmatic SHACL subset. This is explicitly application/service logic on top of the same generic triple storage; no extra storage tables or schema extensions have been added.

Supported in this iteration:

- `sh:targetClass`
- `sh:path`
- `sh:class`
- `sh:nodeKind`
- `sh:datatype`
- `sh:in`
- `sh:minCount`
- `sh:maxCount`

Key limits of this MVP:

- it is not a complete SHACL engine
- shape definitions can be passed explicitly to the validation API
- the architecture now uses a `ShapeRepository` as a generic abstraction between the validation logic and the source of shapes
- `ShapeRepository` combines a code/config source with a first triple-backed read path for supported SHACL shapes
- shape resolution remains generic and works on triples and target classes, without domain-specific mapping
- `sh:nodeKind` is validated pragmatically against the RDF term kind of the supplied value
- `sh:in` is validated pragmatically against a list of allowed values
- `sh:class` works pragmatically through explicit `rdf:type` triples; there is no RDFS/OWL inference
- blank-node variants of `sh:nodeKind` can be read and evaluated, but the current core API itself writes only IRI and literal terms
- validation uses the same existing OneDB storage: `Triples`, `valueList`, `dataTypes` and the relevant `dt*` tables

Write path behavior:

- `POST /triples` validates the projected subject graph when relevant shapes are available for the subject
- `POST /triples/batch` in `all-or-nothing` mode validates the final transaction state per affected subject
- when no relevant shapes are available, the generic triple write is simply allowed

Public generic validation routes:

- `POST /validation/subjects/:subjectValueListId`
  - validates an existing subject against an explicitly supplied shape definition
- `POST /validation/subjects/:subjectValueListId/resolved`
  - validates an existing subject against shapes resolved through `ShapeRepository`
- `GET /validation/subjects/:subjectValueListId/shapes`
  - returns the relevant resolved shapes and can optionally also show the current subject graph

Why this stays generic:

- the core API exposes no domain-specific datasets, screen models or use-case assemblers
- the validation endpoints work on `valueList.id`, triples and shape definitions, not on domain objects
- the expanded retrieval routes return only generic triple expansion for `subject` and `subject + predicate`
- the shape source is abstracted; the validation logic does not know whether a shape comes from code, config or triples
- the runtime uses generic contracts such as `ShapeCatalog` and `SubjectGraphRepository` for this, so the validation orchestration is not tied directly to OneDB/PostgreSQL SQL

## Triple-backed shapes

The first triple-backed shape read step supports a pragmatic pattern in which shapes themselves can be stored as generic triples:

- `ShapeIRI rdf:type sh:NodeShape`
- `ShapeIRI sh:targetClass ClassIRI`
- `ShapeIRI sh:property PropertyShapeIRI`
- `PropertyShapeIRI sh:path PredicateIRI`
- optionally:
  - `PropertyShapeIRI sh:class ClassIRI`
  - `PropertyShapeIRI sh:nodeKind NodeKindIRI`
  - `PropertyShapeIRI sh:datatype DatatypeIRI`
  - repeated `PropertyShapeIRI sh:in AllowedValue`
  - `PropertyShapeIRI sh:minCount IntegerLiteral`
  - `PropertyShapeIRI sh:maxCount IntegerLiteral`

This keeps storage entirely within the same OneDB schema:

- `Triples`
- `valueList`
- `dataTypes`
- `dtString` for shape, predicate, class and datatype IRIs
- `dtString` and the other existing literal tables for `sh:in` values
- the relevant numeric `dt*` tables for `sh:minCount` and `sh:maxCount`

Key pragmatic choice:

- in the triple-backed MVP, `sh:in` is read as repeated `sh:in` triples on a property shape, not with a full RDF collection/list parser

This step is deliberately limited to the supported SHACL subset. A next iteration can build on it with more constraint types and richer shape resolution, without making the core API domain-specific.

## Reliability and consistency

This iteration further tightens the core API without extending its functional scope:

- handled `HttpException` responses with `5xx` are now logged as handled warnings, while genuinely unexpected errors keep error logging
- shared RDF metadata resolution for triple reads and subject graph reads now lives in one place, so semantic interpretation stays consistent
- batch error mapping uses one shared helper, so request mapping and runtime processing follow the same status and message rules
- explicit shape input now also guards that `minCount` may not exceed `maxCount`

Remaining risk inherent to the existing OneDB schema:

- because of the polymorphic design, `valueList.valueId` cannot be enforced with an ordinary foreign key to all `dt*` tables at once
- read-time integrity checks therefore remain necessary to surface dangling combinations between `valueList` and the relevant `dt*` table early
- `Triples.subjectId`, `Triples.predicateId` and `Triples.objectId` are foreign keys to `valueList`, but the semantic correctness of those references remains a responsibility of the service and validation layer

### RDF semantics

The core API no longer writes extra internal metadata triples to enforce RDF semantics. Applications that want to record namespace, prefix or other RDF conventions explicitly can store those triples themselves through the same generic endpoints.

Supported RDF literal datatypes:

- `xsd:string`
- `xsd:boolean`
- `xsd:short`
- `xsd:int`
- `xsd:long`
- `xsd:integer`
- `xsd:decimal`
- `xsd:double`
- `xsd:float`
- `xsd:date`
- `xsd:time`
- `xsd:anyURI`
- `xsd:dateTime`
- `xsd:hexBinary`

## Examples

Legacy create form:

```json
{
  "subject": { "type": "uri", "value": "https://example.org/Patient/55" },
  "predicate": { "type": "uri", "value": "https://example.org/openEHR/value" },
  "object": { "type": "boolean", "value": true }
}
```

Turtle-like create form:

```json
{
  "subject": { "term": "<https://example.org/Observation/77>" },
  "predicate": { "term": "<https://example.org/openEHR/value>" },
  "object": { "term": "\"13:45:00\"^^xsd:time" }
}
```

Expanded output:

```ts
{
  tripleId: '44',
  subjectValueListId: '101',
  predicateValueListId: '102',
  objectValueListId: '103',
  subject: {
    valueListId: '101',
    dataTypeId: 11,
    dataType: 'dtString',
    rawValue: 'https://example.org/fhir/Patient/42',
    rdfTermType: 'iri',
    rdfTerm: '<https://example.org/fhir/Patient/42>'
  },
  predicate: {
    valueListId: '102',
    dataTypeId: 11,
    dataType: 'dtString',
    rawValue: 'https://example.org/openEHR/value',
    rdfTermType: 'iri',
    rdfTerm: '<https://example.org/openEHR/value>'
  },
  object: {
    valueListId: '103',
    dataTypeId: 12,
    dataType: 'dtBoolean',
    rawValue: true,
    rdfTermType: 'literal',
    rdfDatatype: 'xsd:boolean',
    rdfTerm: 'true'
  }
}
```

## Development

Install:

```bash
npm install
```

Development server:

```bash
npm run start:dev
```

Or shorter:

```bash
npm run dev
```

Build:

```bash
npm run build
```

Typecheck:

```bash
npm run typecheck
```

Tests:

```bash
npm run test
```

Integration tests against a local PostgreSQL instance:

```bash
npm run test:integration
```

Reload the generic fixtures:

```bash
npm run seed
```

Swagger:

- UI: `/docs`
- OpenAPI JSON: `/docs/openapi.json`

## Local Docker workflow

For a reproducible development start from a clean environment:

1. Start the stack:

```bash
docker compose up --build
```

2. Wait until both services are healthy:
   - PostgreSQL on `localhost:5432`
   - API on `http://localhost:3000`

3. Test the generic API flow right away:
   - Swagger UI: `http://localhost:3000/docs`
   - Health: `curl http://localhost:3000/health`
   - Query seeded triples:

```bash
curl "http://localhost:3000/triples?subjectType=uri&subjectValue=https://example.org/resources/observation-1"
```

4. Reset to a completely clean local state when needed:

```bash
docker compose down -v
```

This workflow deliberately stays small:

- `postgres` initializes the existing OneDB schema through `docker/postgres/initdb/10-onedb-schema.sh`
- `api` starts NestJS + Fastify and runs `npm run seed` idempotently for the generic fixtures
- there are no extra infrastructure services, projections or screen-specific helper layers

## Generic fixtures

The seed flow uses only existing OneDB storage objects:

- `dataTypes`
- `valueList`
- `Triples`
- `dtShort`
- `dtInt`
- `dtLong`
- `dtDecimal`
- `dtInteger`
- `dtFloat`
- `dtDouble`
- `dtDate`
- `dtTime`
- `dtDateTime`
- `dtString`
- `dtBoolean`
- `dtBinary`

The fixtures consist of:

- `sql/fixtures/10-minimal-datatype-catalog.sql`
- `sql/fixtures/20-generic-uri-values.sql`
- `sql/fixtures/30-generic-triples.sql`

They are idempotent and stay generic:

- a minimal datatype catalog
- generic URI values
- generic triples for development and testing

Screen models, use-case-specific compositions and domain-specific datasets are deliberately not seeded.

## API collection

A simple Postman collection is included:

- collection: [postman/HealthyData OneDB Core API.postman_collection.json](./postman/HealthyData%20OneDB%20Core%20API.postman_collection.json)
- environment: [postman/HealthyData Local.postman_environment.json](./postman/HealthyData%20Local.postman_environment.json)

With it you can immediately:

- `GET /health`
- `GET /docs/openapi.json`
- query a seeded subject generically through `GET /triples`
- write a generic triple through `POST /triples`
- write a batch through `POST /triples/batch`

## Quick generic API flow

After `docker compose up --build` you can walk through this flow right away:

1. Check health:

```bash
curl http://localhost:3000/health
```

2. Read seeded generic triples:

```bash
curl "http://localhost:3000/triples?subjectType=uri&subjectValue=https://example.org/resources/observation-1"
```

3. Write a new generic triple:

```bash
curl -X POST http://localhost:3000/triples \
  -H "Content-Type: application/json" \
  -d '{
    "subject": { "type": "uri", "value": "https://example.org/resources/observation-demo" },
    "predicate": { "type": "uri", "value": "https://example.org/predicates/status" },
    "object": { "type": "string", "value": "review" }
  }'
```

4. Run the integration tests against the same local PostgreSQL server:

```bash
docker compose exec api npm run test:integration
```

## Test bootstrap

The e2e tests stay Linux- and CI-friendly:

- they use only PostgreSQL and the schema file from `sql/`
- they apply the schema idempotently
- they reset only the mutable OneDB tables between tests
- they rely exclusively on `dataTypes`, `valueList`, `Triples` and the active `dt*` tables

## Out of scope

- domain-specific EHR endpoints in the core API
- screen models or composition endpoints
- extending the storage model with extra tables
- heavy ORM abstraction over OneDB

## Core API boundaries

What belongs in the core API:

- generic triple storage and retrieval over `Triples`, `valueList`, `dataTypes` and the existing `dt*` tables
- generic mapping of RDF-like terms to typed values
- generic validation and shape resolution patterns
- OpenAPI contracts for generic endpoints

What falls outside it:

- screen-oriented endpoints
- view assemblers
- domain-specific runtime use cases
- separate endpoint families for substantive interpretations such as datasets, specifications or mappings
