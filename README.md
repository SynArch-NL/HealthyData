# HealthyData OneDB API MVP

This project provides a generic backend API on top of a OneDB-based EHR concept, with PostgreSQL as the database and without extending the storage model beyond the OneDB schema and what [ADR 0002](./docs/architecture/adr-0002-one-table-per-rdf-term-kind.md) allows.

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
- `dtIri`
- `dtTypedLiteral`, with the lookup table `literalDatatypes`
- `dtLangString`, with the lookup table `languageTags`

The core API adds no storage structures beyond a typed value table or lookup table for a new RDF term kind or datatype ([ADR 0002](./docs/architecture/adr-0002-one-table-per-rdf-term-kind.md)). New logic is handled in services, mapping and validation.

Each value is stored once per `dt*` table and reused. Fixed-size values are unique through a btree constraint (`uq_<table>_value`). Variable-length values (`dtDecimal`, `dtInteger`, `dtString`, `dtBinary`, `dtIri`) are unique through an exclusion constraint over a hash index (`ex_<table>_value`); a typed literal is unique within its datatype through a unique index on `("datatypeId", md5("value"))`, and a language-tagged literal within its language through one on `("languageTagId", md5("value"))`. The hash and the digest serve the same purpose: a btree index entry in PostgreSQL is limited to 2704 bytes, which caused longer texts and binary values to be rejected with `500`. A hash index stores only a hash code and compares the values themselves, so long values are now limited only by the request body limit, and an `xsd:decimal` or `xsd:integer` also by PostgreSQL's `numeric` limits (see `docs/api/api-layer.md`). Re-applying the schema converts existing databases; the values are preserved.

## Typed values

The typed-value layer always writes through:

1. the correct `dt*` table
2. `valueList(dataTypeId, valueId)`
3. optionally `Triples`, when the value is part of a triple

### Mapping

Each literal datatype has one row in the registry of `src/domain/datatypes/literal-datatypes.ts`, and its table in `src/infrastructure/onedb-values/one-db-value.tables.ts`; the lists of the API, its Swagger enums and the storage derive from them. `npm run check:documents` compares this table with both.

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
| `string` / `xsd:string` | `11` | `dtString` |
| `boolean` / `xsd:boolean` | `12` | `dtBoolean` |
| `hexBinary` / `xsd:hexBinary` | `13` | `dtBinary` |
| `uri`, `<...>`, `termType: "iri"` | `14` | `dtIri` |
| `xsd:anyURI` (and any later datatype without a table of its own) | `15` | `dtTypedLiteral`, with the datatype IRI in `literalDatatypes` |
| `rdf:langString` (`"tekst"@nl`) | `16` | `dtLangString`, with the tag in `languageTags` |

Key choices:

- `integer` no longer routes to the smallest fitting integer table; explicit `short`, `int` and `long` now exist alongside `integer`.
- `decimal` and legacy `numeric` both land in `dtDecimal`.
- Each RDF term kind has its own table ([ADR 0002](./docs/architecture/adr-0002-one-table-per-rdf-term-kind.md)): an IRI is never confused with a string that looks like one, and `"x"`, `<x>` and `"x"^^xsd:anyURI` on one subject and predicate are three triples. `sql/OneDB Postgres.sql` refuses a database from before the split (2026-10-26) and names the version that still converts it, if there is one.
- The subject and the predicate of a triple are IRIs, and an IRI follows the IRI grammar; an `xsd:anyURI` literal may be relative ([ADR 0009](./docs/architecture/adr-0009-subjects-and-predicates-are-iris.md), [docs/api/api-layer.md](./docs/api/api-layer.md#iris-and-where-a-literal-may-stand)). What an older HD stored outside these rules stays readable, and [docs/operations/terms-outside-the-iri-rules.md](./docs/operations/terms-outside-the-iri-rules.md) lists it.
- `dateTime` is normalized to UTC before the value is stored in `dtDateTime`, to the millisecond; see [docs/api/api-layer.md](./docs/api/api-layer.md#dates-and-times) for the accepted forms.
- `time` is stored without a time zone, matching `time` in PostgreSQL.
- Every input style of a value, the semantic filters of `GET /triples` and the `sh:in` values of the legacy shape routes parse a literal with one parse per datatype (`src/domain/datatypes/literal-datatypes.ts`), so a value gives the same stored value in each style, or `400` in each. A literal without a datatype is an `xsd:string`, whatever it looks like; a boolean is `true`, `false`, `1` or `0`; a number takes the XSD lexical form of its datatype, so `0x1F` is no `xsd:double`. See [docs/api/api-layer.md](./docs/api/api-layer.md#triple-input) for the input styles.

## Generic triples

The core API deliberately exposes triples only through generic routes:

- `POST /triples`: store one triple
- `POST /triples/batch`: store several triples, `all-or-nothing` or `best-effort`; an `all-or-nothing` batch with an item that passes the request's schema check and fails before anything is written answers `400` with that item's message and its position (`index`); a request that the schema check refuses has none, and its message names the item by its path (`items.<n>.…`)
- `POST /triples/transaction`: delete and insert exact triples atomically (see SHACL Core validation)
- `GET /triples`: query by IDs or exact values, with `limit` (`1` to `1000`, default `50`) and `cursor` or `offset`, each in decimal digits
- `GET /triples/:tripleId`
- `GET /triples/subjects/:subjectValueListId`: the triples of one subject, in pages of `TRIPLE_SUBJECT_PAGE_SIZE` (default `10000`) with `nextCursor`
- `GET /triples/subjects/:subjectValueListId/predicates/:predicateValueListId`: paged the same way
- `POST /triples/subjects/search`: subjects matching all given predicate/object patterns, each with its complete graph, paged by `cursor` and `limit` (`1` to `1000` subjects, default `50`, a JSON integer or a string of decimal digits); with the RDF term fields unless `includeMetadata` is `false`, the default of every read of triples (`true`; until 2026-12-20 this route's was `false`); at most `TRIPLE_SEARCH_MAX_PATTERNS` patterns (default `20`, at most `50`) and `TRIPLE_SEARCH_MAX_OBJECTS` objects over all patterns (default `10000`), above which it answers `400`

[docs/api/api-layer.md](./docs/api/api-layer.md) describes the input forms, filters and responses.

Every route except `GET /health` and the OpenAPI document requires a client credential and a scope; see [Authentication, scopes and TLS](#authentication-scopes-and-tls).

The HTTP request body limit is configurable through `HTTP_BODY_LIMIT_BYTES` (default `8388608`, i.e. 8 MiB; at most 64 MiB). It applies to all routes, including the transactional `POST /triples/batch`; a body above the configured limit returns `413` before any processing or storage starts. A JSON body may nest at most 32 levels of objects and arrays; a deeper one returns `400` before it is validated.

The arrays of a request and the `offset` of `GET /triples` have maxima of their own, each a setting; a request above one returns `400` with the maximum before anything is read or written ([`docs/api/api-layer.md`](docs/api/api-layer.md#batch-behavior-of-post-triplesbatch)). The page size of the subject reads refuses nothing: it splits a read into pages.

| Setting | Bounds | Default |
| --- | --- | --- |
| `TRIPLE_BATCH_MAX_ITEMS` | the `items` of `POST /triples/batch` | `250000` |
| `TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS` | the `items` of a best-effort batch, which validates each item on its own under the validation lock | `100` |
| `TRIPLE_TRANSACTION_MAX_INSERTS` | the `insert` of `POST /triples/transaction` | `250000` |
| `TRIPLE_TRANSACTION_MAX_DELETES` | the `deleteTripleIds` of `POST /triples/transaction` | `250000` |
| `TRIPLE_QUERY_MAX_OFFSET` | the `offset` of `GET /triples`; a deeper page follows `nextCursor` | `100000` |
| `TRIPLE_SUBJECT_PAGE_SIZE` | the triples in one response of `GET /triples/subjects/:subjectValueListId` and its predicate route | `10000` |
| `VALIDATION_SHAPE_MAX_PROPERTIES` | the `properties` of the JSON shape of `POST /validation/subjects/:subjectValueListId` | `1000` |
| `VALIDATION_SHAPE_MAX_IN_VALUES` | the `in` values of all those properties together | `10000` |

The defaults of the batch and the transaction are those of `SHACL_MAX_DATA_TRIPLES`: a client may write or replace a whole dataset in one request.

`VALIDATION_SHAPE_MAX_IN_VALUES` takes at most `12000`, which the default worker heap holds with a margin of a quarter beside a store of the subject alone; stored triples come on top, within `SHACL_MAX_DATA_TRIPLES`. The values cost the most over 1,000 properties, each with `path`, `class`, `nodeKind`, `minCount` and `maxCount`, with the shape's IRIs at 2,048 characters: 19,000 validated on the default heap, 19,500 did not, and 12,000 validated on 768 MiB ([#259](https://github.com/SynArch-NL/HealthyData/issues/259)). `npx tsx scripts/measure-shape-in-values.ts` repeats the measurement on the heap that `SHACL_WORKER_MAX_OLD_GENERATION_MB` sets, and with `--search` finds the most values that validate in each layout.

All triple storage uses only:

- `Triples`
- `valueList`
- `dataTypes`
- the existing `dt*` tables and their lookup tables

`subjectId`, `predicateId` and `objectId` always refer to `valueList.id`.

## SHACL Core validation

The production write path runs `shacl-engine@1.1.3` directly on RDF from
OneDB. A single snapshot contains the data and the stored shapes, including RDF lists,
nested shapes, logical combinations, Core targets, the property paths the engine evaluates (see [Storing shapes](#storing-shapes)) and
`rdfs:subClassOf` semantics. There is no schema registry, extra table or default
domain content. Install a complete shape set in one atomic batch.

Single writes and both batch modes validate the complete resulting graph,
including indirectly affected resources. With `SHACL_INCREMENTAL_VALIDATION=true` a
write validates only the focus nodes whose verdict the write can change, together with
everything their validation reads; a write that touches the shapes still validates in full
(see `docs/architecture/incremental-validation.md`). It is off by default. All-or-nothing commits everything or nothing;
best-effort judges each individual write as its own transaction.
A PostgreSQL transaction lock serializes these writes, with a limit on the wait
(see [Limits on waiting](#limits-on-waiting)). Direct SQL writes
outside the API must respect the same lock; they are not covered by API validation.

Routes:

- `GET /validation/capabilities`: engine, supported profile, `incrementalValidation`, runtime limits (`limits`: `mutationTimeoutMs`, `auditTimeoutMs`, `maxDataTriples`, `maxReportResults` and `workerMaxOldGenerationMb`) and `storedShapes`: whether the stored shapes, as this instance last read them, let a write validate incrementally (`incremental`, `full` or `unknown`, with a `reason`; see [docs/api/api-layer.md](docs/api/api-layer.md#validation-api)).
- `POST /validation/dataset`: full, non-mutating audit.
- `POST /triples/transaction`: `{deleteTripleIds, insert, expectedStateHash, dryRun}`.
  Requires the `triples:transaction` scope, and `shapes:write` when it inserts or
  deletes shape triples (a dry run too). Start with `dryRun: true`: the response contains the
  SHA-256 hash of the exactly affected subject graphs, counts and the validation report.
  Use that hash for the commit. Missing delete IDs or a stale hash
  return 409. A commit also returns the ids of the inserted triples (`insertedTripleIds`, in the
  order of `insert`) and the hash of the affected subject graphs after it (`stateHash`), which a dry
  run of a next change to the same subjects returns. A commit writes within the transaction and then validates
  the dataset as written once; a violation returns 400 and rolls back the whole
  transaction. A dry run validates the intended end state in memory, with the inserted values as
  storage will hold them, so it gives the verdict of the commit. Only exactly designated triples are
  deleted; shared values and other graphs are preserved. A value stays stored after its last
  triple is deleted; the database owner erases it ([`docs/operations/erasing-values.md`](docs/operations/erasing-values.md)).

The subject routes under `/validation/subjects` are legacy adapters to the same engine (see
[Legacy JSON shape adapters](#legacy-json-shape-adapters)); complete Core shapes are stored as RDF
(see [Storing shapes](#storing-shapes)).
Every route that returns a report (the dry run and commit of a transaction, the audit and the
subject routes) uses one contract, listed in [docs/api/api-layer.md](docs/api/api-layer.md#validation-reports):
`valid`, `conforms`, `errors`, `warnings`, `appliedShapeIds` and `truncated`. The `400` of a write, and
the error of a best-effort batch item, carry `errors`, `appliedShapeIds` and `truncated`. Each result has
`code`, `shapeId`, `subject`, `path` and `message`, with `focusNode`, `sourceShape`,
`constraintComponent`, `severity` and nested `details`.
Only Violation blocks; Warning/Info are listed separately in `warnings`. A report holds at most
`SHACL_MAX_REPORT_RESULTS` results (default 1,000) and 4,000,000 characters of results, nested details
included, violations first and in the order of their focus nodes; a report that was cut has
`truncated: true`, and `valid` and `conforms` still count every result. A
result does not return the value that failed: a report can reach clients and logs that must not hold
the data, and the focus node and path find it.

SPARQL, scripts, AF, imports and recursive shapes are rejected, and so is
`sh:qualifiedValueShapesDisjoint true` until the engine counts disjoint qualified values correctly
([ADR 0004](docs/architecture/adr-0004-refuse-disjoint-qualified-value-shapes.md),
[#102](https://github.com/SynArch-NL/HealthyData/issues/102)). So are a property path that nests path operators, `sh:flags` other than `i`, `m` and `s`,
a `sh:pattern` that can backtrack exponentially, and a `sh:languageIn` member with an upper-case letter or the
wildcard `*`, where the engine's verdict would be wrong or costly
([ADR 0006](docs/architecture/adr-0006-deviations-from-shacl-core.md); see [Storing shapes](#storing-shapes)
for the rules and for the deviations that are documented instead). A dataset that already holds such a shape answers
400 to every validated write until a write with `shapes:write` removes or corrects the refused triple: it sets
`sh:qualifiedValueShapesDisjoint` to `false`, or changes the path, the pattern or the flags. A `sh:languageIn` member is replaced
in the same transaction, or the `sh:languageIn` triple is deleted; deleting only the member's `rdf:first` leaves a
malformed list.
`InvalidShapesGraph` (400) distinguishes schema errors from data violations.
Worker errors, timeouts and the limits return recognizable 503 codes and a rollback,
never a bypass. The error response carries the code in `code` (`ValidationEngineFailure`,
`ValidationTimeout`, `ValidationResourceLimit`, also when the worker runs out of its heap, and
`ValidationWorkLimit`, the bound on the edges of paths below) and
`retryable`, which is `false` for all four: the same request against the same data and shapes takes
the same time, memory and work, and fails in the engine again. Only a validation whose worker was stopped
from outside by a signal, as at shutdown or by the system's out-of-memory killer, is a retryable
`ValidationEngineFailure`; a crash of the worker is not. An engine failure answers with a
fixed message; the engine's own goes to the log. The worker caches compiled shapes by content hash, never data.
The worker is a child process of HD ([ADR 0012](docs/architecture/adr-0012-validation-in-a-child-process.md)),
which gets none of HD's settings: a validation that runs out of its heap ends that process, not HD,
and the next validation starts a new one. HD logs each end of that process and each timeout as a
warning, and each restart with why the previous process ended; with incremental validation on, it
logs why a write validates in full (`docs/architecture/incremental-validation.md`). That process aborts, so the Docker stack keeps no core dumps
of HD's container (`ulimits: core: 0`): a core would hold the validated data. An installation that keeps
core dumps does the same.
Defaults: 30 seconds of engine execution per mutation, 5 minutes for an audit,
250,000 stored triples and a worker heap limit of 1,024 MiB.
All four are configurable through the SHACL environment variables; the heap through
`SHACL_WORKER_MAX_OLD_GENERATION_MB`. A full validation holds the whole dataset in the
worker's memory, measured on synthetic data: about 18 MiB plus 1.9 KiB per triple for resources
of twelve classes, and about 28 MiB plus 2.26 KiB for triples of one predicate that each have a
subject of their own. 1,024 MiB held about 520,000 triples of the first data and 2,048 MiB about
1,050,000, so a higher `SHACL_MAX_DATA_TRIPLES` needs a larger heap. HD warns at start when
`SHACL_MAX_DATA_TRIPLES` is above (heap − 64) × 362, which keeps a margin of 25% on 2.26 KiB per
triple; the defaults are within it. In the default mode the limit bounds the whole store: above
it every validated write answers `503` `ValidationResourceLimit`. Memory is needed beyond the
worker's heap as well: at 250,000 triples and the default heap, the worker's process peaked at
about 750 MiB and HD's own at about 360 MiB.
`GET /validation/capabilities` reports all four under `limits`
(`workerMaxOldGenerationMb` for the heap), and the report limit as `maxReportResults`.

A validation is also bounded in its work: `SHACL_MAX_PATH_EDGES` (default 2,000,000) is the most
edges that the steps of one validation follow, summed over its shapes and focus nodes, in both
validation modes, in a dry run, in an audit and in the legacy subject routes. Each step counts the
edges it follows from every node where it starts, a repetition path every edge of its walk. Most
steps are those of the property paths; the steps by which the engine finds the targets of
`sh:targetSubjectsOf` and `sh:targetObjectsOf` and the subclasses of a class count too, and so do
those of compiling the shapes, which the worker does in the first validation with them and again
after a validation that ended with an error. So a full validation can follow more edges than an
incremental one, and the same request a few more on a worker that compiles its shapes. Above the
bound the worker ends the validation with `503` `ValidationWorkLimit` ("SHACL path edge limit
exceeded"), and HD logs a warning that names the setting. The sum can grow with the square of the data, although each focus node takes time linear
in what its path reaches: for focus nodes on one chain that their repetition path follows, such as
`sh:targetClass` over a hierarchy with `[sh:oneOrMorePath ex:partOf]`, or for a sequence path
through one node with many edges. A chain of 4,000 such nodes follows about 8,000,000 edges and
took about a minute; with the default the validation ends after about 16 seconds, before the
mutation timeout. The store of resources of twelve classes above, under 96 property shapes, follows
about 0.9 edges per triple: 225,000 at 250,000 triples and 945,000 at 1,050,000. The default allows
about eight edges per triple at the default triple limit, so a larger `SHACL_MAX_DATA_TRIPLES` can
need a larger bound. `GET /validation/capabilities` does not report it. With
`SHACL_INCREMENTAL_VALIDATION=true` an instance learns the shapes only from a full validation that
passes: until then, after a start or a change of the shapes, every write to a store whose full
validation is over the bound is refused, as it is for a store whose full validation runs past the
mutation timeout.

Storage limits remain: no native blank nodes, no
arbitrary literal datatypes, and OneDB may normalize numeric/date lexical
forms. The nodes of the shapes' RDF lists and paths are treated as blank
nodes by the validator ([ADR 0005](docs/architecture/adr-0005-blank-nodes-of-the-shapes-only.md));
an RDF list in data stays a list of IRIs. Shapes must follow the concrete storage contract.

## Storing shapes

Shapes are ordinary triples in the same store as the data, written through the same routes. Because they follow the OneDB storage contract, a few rules apply:

- Write a complete shape set in one `all-or-nothing` batch or one `POST /triples/transaction`, so validation never sees half a shape set. A write that touches the shapes validates the whole dataset against the new shapes.
- OneDB has no blank nodes. Give node shapes, property shapes, RDF list nodes and path nodes an IRI of their own. The validator treats as blank nodes exactly the nodes of the shapes' lists and paths: the nodes of the lists that `sh:in`, `sh:and`, `sh:or`, `sh:xone`, `sh:languageIn` and `sh:ignoredProperties` name, and the path nodes that `sh:path` reaches (`rdf:first`/`rdf:rest` sequences, `sh:inversePath`, `sh:alternativePath`, `sh:zeroOrMorePath`, `sh:oneOrMorePath`, `sh:zeroOrOnePath`). As SHACL has it for a blank node, `sh:pattern`, `sh:minLength` and `sh:maxLength` hold for none of them. Any other IRI stays an IRI, also an RDF list in data, and a report names it by its IRI. Such a node of the shapes may not be used as a predicate (`InvalidShapesGraph`), and a literal may not stand in for one. A write that makes a node part of the shapes' lists or paths is refused with `InvalidShapesGraph`, naming the node, when that node carries stored `rdf:first`, `rdf:rest` or path-operator triples that the write does not send itself: such triples may have been written, without `shapes:write`, before any shape named the node. Send a shape with the nodes of its lists and paths in one write, in an all-or-nothing batch or a transaction: in a best-effort batch each item is a write of its own. A stored triple that a write sends again was there before it, so sending only the triple that names a stored list again is no takeover. Sending planted triples with the shape makes them part of it, so do that only for triples that belong to it. Otherwise delete them and write the shape in one transaction: a deletion in a write of its own leaves a gap in which they can be written again. A takeover stored before this check is not found by the audit ([ADR 0005](docs/architecture/adr-0005-blank-nodes-of-the-shapes-only.md), [#163](https://github.com/SynArch-NL/HealthyData/issues/163)).
- `sh:in`, `sh:and`, `sh:or`, `sh:xone`, `sh:languageIn`, `sh:ignoredProperties` and sequence and alternative paths take an RDF list: an `rdf:first`/`rdf:rest` chain that ends in `rdf:nil`. A repeated `sh:in` without a list is rejected with `InvalidShapesGraph`.
- A property path is one step, or a sequence of two or more steps. A step is a predicate; `sh:inversePath`, `sh:zeroOrOnePath`, `sh:zeroOrMorePath` or `sh:oneOrMorePath` around a predicate; or `sh:alternativePath` of predicates. For example `(ex:id [sh:inversePath ex:id])` and `([sh:alternativePath (ex:p ex:q)] ex:r)` are supported. The engine reads the operand of an operator as a predicate, so a path that nests operators finds no or too few values, and a constraint on it would not be checked. HD refuses such a path with `InvalidShapesGraph`: an operator around another operator (`[sh:inversePath [sh:alternativePath (ex:p ex:q)]]`), an alternative with a member that is not a predicate, an operator around a sequence, a sequence inside a sequence (write it as one sequence instead), and `rdf:nil` (`()`) as the whole path, which the engine reads as an empty sequence ([ADR 0006](docs/architecture/adr-0006-deviations-from-shacl-core.md), [#116](https://github.com/SynArch-NL/HealthyData/issues/116)). HD evaluates `sh:zeroOrMorePath` and `sh:oneOrMorePath` itself: it evaluates a repetition path from a focus node in time linear in the nodes and edges it reaches from there, and evaluates it again for each focus node of the shape ([#194](https://github.com/SynArch-NL/HealthyData/issues/194)); `SHACL_MAX_PATH_EDGES` bounds the sum ([SHACL Core validation](#shacl-core-validation)).
- Counts and lengths (`sh:minCount`, `sh:maxCount`, `sh:minLength`, `sh:maxLength`, `sh:qualifiedMinCount`, `sh:qualifiedMaxCount`) are `xsd:integer` literals, `sh:pattern` and `sh:flags` are `xsd:string`, and `sh:closed`, `sh:deactivated`, `sh:uniqueLang` and `sh:qualifiedValueShapesDisjoint` are `xsd:boolean`. `sh:class`, `sh:datatype`, `sh:nodeKind`, `sh:targetClass`, `sh:targetSubjectsOf` and `sh:targetObjectsOf` take an IRI.
- `rdfs:subClassOf` triples in the store count for `sh:targetClass` and `sh:class`, as SHACL Core defines.
- Literal values in shapes (`sh:in`, `sh:hasValue`, the range constraints) must match how OneDB stores values; OneDB normalizes some lexical forms, for example `xsd:dateTime` to UTC.
- The members of `sh:languageIn` are `xsd:string` literals in lower case (`"nl"`, `"en-us"`): HD stores language tags in lower case, so an upper-case member is refused with `InvalidShapesGraph`. So is the wildcard `"*"`, which the engine would match against no tag at all; to allow any language, leave `sh:languageIn` out. `sh:message`, `sh:name` and `sh:description` may be language-tagged; a validation report joins all messages of a result with `; `, whatever their language.
- `sh:pattern` runs as a JavaScript regular expression, not in the XPath dialect that SHACL names. Character class subtraction and the classes `\i` and `\c` do not exist, and `\p{Lu}` is not a Unicode class, because the `u` flag is not accepted. `sh:flags` takes only `i`, `m` and `s`. A pattern that can take exponential time on some values is refused with `InvalidShapesGraph`: one in which a part that repeats (`*`, `+`, `{2,}`, `{25}`) holds a quantifier whose count varies (`*`, `+`, `?`, `{1,3}`), as `^(a+)+$` and `^(a?){25}a{25}$` do; one with more than 25 varying quantifiers; and one with syntax the check cannot read, such as lookbehind. An optional part and a fixed count are fine: `^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$` and `^[1-9][0-9]{3}( ?[A-Z]{2})?$` are accepted. The check is a heuristic. It also refuses `^[a-z]+(-[a-z]+)*$`, which runs in linear time; `^[a-z](-[a-z]|[a-z])*$` matches the same values and is accepted. It lets `^(a|a)*$` and polynomial patterns such as `.*.*=.*` through, which the mutation timeout then bounds ([ADR 0006](docs/architecture/adr-0006-deviations-from-shacl-core.md)).

The engine deviates from SHACL Core in a few places that HD does not refuse. A shape that relies on SHACL Core there gets another verdict:

- **Closed shapes.** A closed shape (`sh:closed true`) allows the first predicate of every property shape's path, where SHACL Core allows only the paths that are IRIs. A forward `ex:p` is therefore allowed by `[sh:inversePath ex:p]`, a sequence `(ex:p ex:q)`, `[sh:zeroOrMorePath ex:p]`, `[sh:oneOrMorePath ex:p]` and `[sh:zeroOrOnePath ex:p]`, and by `[sh:alternativePath (ex:p ex:q)]`, which does not allow `ex:q`. The path of a deactivated property shape is not allowed.
- **Implicit class targets.** Every `sh:NodeShape` is an implicit class target, also when it is not an `rdfs:Class`, so data typed with the IRI of a node shape is validated against it. A `sh:PropertyShape` that is also an `rdfs:Class` is not one, so data typed with its IRI is not validated against it.
- **`sh:languageIn` prefixes.** It matches a prefix without a hyphen boundary: `("en")` also accepts `@eng`, not only `@en` and `@en-us`.

A run of the W3C SHACL Core test suite is recorded in [ADR 0006](docs/architecture/adr-0006-deviations-from-shacl-core.md#conformance-run).

For example, an observation must have exactly one status, `final` or `amended`. In Turtle, with every node an IRI:

```turtle
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://example.org/> .

ex:ObservationShape a sh:NodeShape ;
  sh:targetClass ex:Observation ;
  sh:property ex:ObservationShape-status .

ex:ObservationShape-status sh:path ex:status ;
  sh:minCount 1 ;
  sh:maxCount 1 ;
  sh:in ex:ObservationShape-status-in-1 .

ex:ObservationShape-status-in-1 rdf:first "final" ; rdf:rest ex:ObservationShape-status-in-2 .
ex:ObservationShape-status-in-2 rdf:first "amended" ; rdf:rest rdf:nil .
```

Each statement becomes one item of the batch, with full IRIs in the `term` input form, for example `{ "subject": { "term": "<https://example.org/ObservationShape-status>" }, "predicate": { "term": "<http://www.w3.org/ns/shacl#minCount>" }, "object": { "term": "1" } }`.

## Legacy JSON shape adapters

Three older routes remain for existing clients. They run on the same SHACL Core engine; the JSON shape format itself can only express `sh:targetClass`, `sh:path`, `sh:class`, `sh:nodeKind`, `sh:datatype`, `sh:in`, `sh:minCount` and `sh:maxCount`.

- `POST /validation/subjects/:subjectValueListId` validates an existing subject against a JSON shape in the request. The shape's IRIs, its `id` and `targetClass` and the `path` and `class` of each property, have at most 2,048 characters each, counted as UTF-16 code units; a longer one answers `400`. The shape is converted to RDF with the subject as `sh:targetNode`; a subject without the shape's `targetClass` as `rdf:type` returns a `TargetClassMismatch` error in the report. The target class and `sh:class` look at the stated `rdf:type` only: unlike for a stored shape, an instance of a subclass (`rdfs:subClassOf`) does not count.
- `POST /validation/subjects/:subjectValueListId/resolved` validates the whole dataset against the stored shapes and returns the results for this subject.
- `GET /validation/subjects/:subjectValueListId/shapes` returns summaries of the stored shapes whose `sh:targetClass` matches an `rdf:type` of the subject, in the JSON shape format. Constructs the format cannot express are left out, so the summaries are not the validation source. With `includeGraph=true` the response also contains the subject graph and the complete stored shape graph (`shapeTriples`), read without a validation run; the client then needs `triples:read` as well, since the subject graph is data.

Both `POST` routes read the whole store and hold the validation lock for their validation, as an audit does (see [Limits on waiting](#limits-on-waiting)); an unknown subject answers `404` before the lock is waited for.

`CoreValidationService` gives the verdict of both `POST` routes, as it does for a write; there is no second validator. The summaries come from the stored shapes only, through `ShapeRepository` behind the `ShapeCatalog` port, and the subject graphs from `OneDbSubjectGraphRepository`, behind the `SubjectGraphRepository` port.

## Limits on waiting

A request waits for a pooled connection, for the validation lock, for PostgreSQL and for the
client's own data, and each of these waits has a limit while PostgreSQL answers. The four `DB_*` and
`HTTP_*` limits below are environment variables in milliseconds, from 1 to 86,400,000 (a day):

| Variable | Default | Bounds | When exceeded |
| --- | --- | --- | --- |
| `DB_POOL_ACQUIRE_TIMEOUT_MS` | `10000` | the wait for a pooled connection, connecting included | `503` `DatabaseUnavailable`, `retryable: true`; also when PostgreSQL cannot be reached or refuses the connection |
| `DB_LOCK_TIMEOUT_MS` | `60000` | the wait of a write, a dry run, an audit or a legacy subject validation for the validation lock, in the process and in PostgreSQL together; a connection that the pool gives only after that limit adds up to `DB_POOL_ACQUIRE_TIMEOUT_MS` | `503` `LockTimeout`, `retryable: true`; nothing is written |
| `DB_STATEMENT_TIMEOUT_MS` | `60000` | one SQL statement (PostgreSQL's `statement_timeout`; not the work of `COMMIT`, which PostgreSQL does not cancel) | PostgreSQL cancels the statement, also when its caller has gone; `503` `StatementTimeout`, `retryable: false` |
| `HTTP_REQUEST_TIMEOUT_MS` | `60000` | the time a client takes to send a whole request, headers and body (also Node's `headersTimeout`, which is no longer) | Node answers `408` and closes the connection; it checks every 30 seconds, so the answer can come up to 30 seconds later |
| `SHACL_MUTATION_TIMEOUT_MS`, `SHACL_AUDIT_TIMEOUT_MS` | `30000`, `300000` | the validation of a write and of an audit | `503` `ValidationTimeout` (see [SHACL Core validation](#shacl-core-validation)) |

The validation lock serializes the writes, dry runs and audits (the legacy subject validations
included) of every HD instance on one database. Within one process they wait for it in a queue, first come first served, without a
database connection; only the first of them waits in PostgreSQL. So writers that wait cannot take
the pool from reads. `GET /health` checks the database over a connection of its own, so it answers
while the pool is busy. PostgreSQL sees up to `DB_POOL_MAX` + 1 connections per instance (the pool
closes one that is idle for `DB_IDLE_TIMEOUT_MS`, by default 10 seconds), plus those
of the previous pool while a renewed client certificate replaces it. The limit on the validation lock
applies to that lock only: the rest of the write's transaction has the database's own
`lock_timeout`, and another lock that is not free in time answers `503` `LockTimeout` "Timed out
waiting for a database lock".

An audit (`POST /validation/dataset`, and the legacy `POST /validation/subjects/:subjectValueListId`
and `.../resolved`) holds the validation lock for its whole validation, up to
`SHACL_AUDIT_TIMEOUT_MS`: writes that arrive meanwhile wait, and answer `503` `LockTimeout` after
`DB_LOCK_TIMEOUT_MS`. An audit therefore validates a state that no write changes while it runs.
Reading a snapshot instead would not let writes through sooner: the validator runs one validation at
a time, so they would wait behind the audit there, without a limit. Since every validation in a
process holds the validation lock, none waits in the validator's queue behind another
([#165](https://github.com/SynArch-NL/HealthyData/issues/165)).

HD's connections to PostgreSQL use TCP keepalive, first probing after 10 seconds without traffic, so
an idle connection that goes silent without being closed is given up after the operating system's
keepalive probes fail, not after its default idle time of hours.

A statement whose reply does not come within `DB_STATEMENT_TIMEOUT_MS` plus five seconds ends its
connection. PostgreSQL cancels a statement that runs longer than `DB_STATEMENT_TIMEOUT_MS` itself and
answers, so this limit is for a reply that never comes: a server or proxy that keeps the connection
open without answering acknowledges HD's data and its keepalive probes, so TCP never gives up on it,
and a host that has gone while HD's data is unacknowledged, TCP gives up on only after minutes. The
limit applies to every statement of a transaction (`BEGIN`, the attribution, `COMMIT` and `ROLLBACK`
included), to a read, and to the database check of `GET /health`. The request answers `503`
`Database connection lost` (`GET /health`: `Database is unavailable`), and the pool drops the
connection. Whether a `COMMIT` that got no reply took effect is unknown, and HD logs that.

The writes behind it in the process go on once PostgreSQL sees that HD ended the connection: the
backend's transaction ends, and with it the validation lock. Writes that waited for the lock longer
than `DB_LOCK_TIMEOUT_MS` meanwhile (60 seconds by default, less than the 65 seconds of the reply
limit) have answered `503` `LockTimeout` before that. When PostgreSQL does not see the connection end,
because the network between them dropped its state without a word, the backend keeps the validation
lock, for the writes of every instance, until the limit on a session idle in a transaction below ends
it. When the backend is blocked sending a large reply, it does not act on that limit or on
`statement_timeout`, and keeps the lock until its own TCP gives up on the connection.

PostgreSQL ends a session of HD that stays idle in a transaction for longer than
`SHACL_AUDIT_TIMEOUT_MS` plus `SHACL_MUTATION_TIMEOUT_MS` plus five seconds
(`idle_in_transaction_session_timeout`, set when the connection starts; 335 seconds by default, and at
most 2,147,483,647 milliseconds, the largest value PostgreSQL takes). A transaction of HD is idle
while the SHACL worker validates. This ends a transaction that an HD process left behind when it
went, or that HD can no longer reach, which releases the validation lock it held.

## Reliability and consistency

- handled `HttpException` responses with `5xx` are logged as handled warnings, while genuinely unexpected errors keep error logging
- RDF metadata resolution for triple reads and subject graph reads lives in one place, so semantic interpretation stays consistent
- batch error mapping uses one shared helper, so request mapping and runtime processing follow the same status and message rules
- explicit shape input guards that `minCount` may not exceed `maxCount`
- a transaction whose PostgreSQL connection ends (PostgreSQL restarts or fails over, its backend is terminated, the network connection is reset) answers `503` `Database connection lost`, and the process keeps serving with new connections; an idle connection that goes silent without being closed is noticed by TCP keepalive, one with a statement in flight when its reply has not come within `DB_STATEMENT_TIMEOUT_MS` plus five seconds (see [Limits on waiting](#limits-on-waiting))
- any other uncaught exception ends the process, as Node does by default: run HD under a supervisor that restarts it, such as systemd or a container restart policy ([Running HD outside the development stack](#running-hd-outside-the-development-stack); `npm run dev` starts it again only after a file changes)

Remaining risk inherent to the existing OneDB schema:

- because of the polymorphic design, `valueList.valueId` cannot be enforced with an ordinary foreign key to all `dt*` tables at once
- read-time integrity checks therefore remain necessary to surface dangling combinations between `valueList` and the relevant `dt*` table early
- `Triples.subjectId`, `Triples.predicateId` and `Triples.objectId` are foreign keys to `valueList`, but the semantic correctness of those references remains a responsibility of the service and validation layer

### RDF semantics

OneDB stores each RDF term kind in a table of its own ([ADR 0002](./docs/architecture/adr-0002-one-table-per-rdf-term-kind.md)): IRIs in `dtIri`, `xsd:string` literals in `dtString`, literals of a datatype without a table of its own (`xsd:anyURI`) in `dtTypedLiteral` with their datatype, language-tagged literals (`"Bloeddruk"@nl`, `rdf:langString`) in `dtLangString` with their tag, and each other datatype in its own `dt*` table. A read takes the RDF term from the table that holds the value; nothing is inferred from the value itself, and HD stores no annotation triples. The namespace `urn:healthydata:onedb:meta:`, where HD recorded term kinds before the split, stays reserved: writes into it answer `400`.

Applications that want to record namespace, prefix or other RDF conventions explicitly can store those triples themselves through the same generic endpoints.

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
- `rdf:langString`, only with a language tag, and only as object

SHACL checks the lexical form of `xsd:hexBinary`, `xsd:string` and `xsd:anyURI` in linear time, so their size is bounded by `HTTP_BODY_LIMIT_BYTES` and the validation limits only: an image of 8 MiB, sent as 16,777,216 hex digits, validates once the body limit is above its default. `sh:datatype xsd:string` and `xsd:anyURI` accept characters above U+FFFF, such as emoji. See `docs/api/api-layer.md`, "Large values and characters outside the BMP".

A language-tagged literal is stored with its tag in lower case (RDF compares tags case-insensitively), so `"x"@nl`, `"x"@en` and the plain `"x"` are three values and three triples on one subject and predicate. Reads return the lexical form as `rawValue` and the tag as `language`, with or without metadata. SHACL validation sees the literal with its language, so `sh:languageIn`, `sh:uniqueLang`, `sh:datatype rdf:langString` and `sh:pattern` apply to it; see [Storing shapes](#storing-shapes) for where `sh:languageIn` and `sh:pattern` deviate from SHACL Core. See `docs/api/api-layer.md` for the input rules.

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

Language-tagged literal, as a term (`"Bloeddruk"@nl`) or structured:

```json
{
  "subject": { "term": "<https://example.org/concept/blood-pressure>" },
  "predicate": { "term": "<http://www.w3.org/2000/01/rdf-schema#label>" },
  "object": { "termType": "literal", "value": "Bloeddruk", "language": "nl" }
}
```

Its object reads back as `{ "dataType": "dtLangString", "rawValue": "Bloeddruk", "language": "nl", "rdfTermType": "literal", "rdfDatatype": "rdf:langString", "rdfTerm": "\"Bloeddruk\"@nl", ... }`.

Expanded output:

```ts
{
  tripleId: '44',
  subjectValueListId: '101',
  predicateValueListId: '102',
  objectValueListId: '103',
  subject: {
    valueListId: '101',
    dataTypeId: 14,
    dataType: 'dtIri',
    rawValue: 'https://example.org/fhir/Patient/42',
    rdfTermType: 'iri',
    rdfTerm: '<https://example.org/fhir/Patient/42>'
  },
  predicate: {
    valueListId: '102',
    dataTypeId: 14,
    dataType: 'dtIri',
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

## Authentication, scopes and TLS

HD authenticates services, not people ([ADR 0001](docs/architecture/adr-0001-authentication-and-authorization.md)); the application on top of it authenticates and authorizes its end users. [docs/api/api-layer.md](docs/api/api-layer.md#authentication-scopes-and-tls) describes the contract, including the exact `401`, `403` and `400` answers.

- **Credential:** `Authorization: Bearer <clientId>.<secret>`, or a TLS client certificate of the environment's CA whose CN is the client's `certificateSubject` (`TLS_CLIENT_CERT`, below). `GET /health`, `GET /docs` and `GET /docs/openapi.json` are public.
- **Scopes:** `triples:read` (all `GET /triples*` routes and `POST /triples/subjects/search`), `triples:write` (`POST /triples`, `POST /triples/batch`), `triples:transaction` (`POST /triples/transaction`), `shapes:write` (in addition, for any write that inserts or deletes SHACL shape triples), `validation:read` (`GET /validation/capabilities`, `GET /validation/subjects/:id/shapes`, which with `includeGraph=true` needs `triples:read` too), `validation:audit` (the `POST /validation/*` routes). Give each caller its own client with the fewest scopes it needs.
- **End user:** an optional `x-on-behalf-of` header (at most 256 printable characters) is written to the audit line and set as `hd.on_behalf_of` in the transaction; HD does not interpret it.
- **Audit:** one JSON log line with logger context `Audit` per write (and per read with `AUDIT_LOG_READS=true`), and one per refused request, written at every `LOG_LEVEL`: the audit lines have a logger of their own. A write's line says whether the write committed (`committed`), also when its response failed afterwards, and every line names the TCP peer of the connection (`peer`), taken when the request arrives. A request authenticated by a client certificate names its fingerprint (lowercase hex, as `step certificate fingerprint` prints it) and expiry. Texts a caller chooses are cut to 256 characters, and characters that could disguise a line in a log viewer are written as `\uXXXX` escapes. Under `TLS_CLIENT_CERT=optional` also a warning `certificate-ignored`, once per connection, when a client certificate did not authenticate a request and the bearer credential did. Each transaction of a request sets `hd.client`, `hd.on_behalf_of` and `application_name = hd:<clientId>` in PostgreSQL.

Clients are configured in `AUTH_CLIENTS`, a JSON array; HD holds only the SHA-256 hash of each secret:

```json
[{ "id": "ehr-api", "scopes": ["triples:read", "triples:write", "validation:read"], "secretHashes": ["<sha256 hex>"] }]
```

The id matches `^[a-z0-9][a-z0-9-]{0,63}$`. `secretHashes` takes one to four hashes, so a secret can be rotated without downtime: add the hash of the new secret, switch the client to it, remove the old hash. `certificateSubject` is the CN of the client's TLS client certificate; an entry needs `secretHashes`, `certificateSubject` or both. To create a client:

```bash
npx tsx scripts/hash-client-secret.ts < /dev/null              # new secret (line 1) and its hash (line 2)
printf '%s' "$SECRET" | npx tsx scripts/hash-client-secret.ts  # the hash of an existing secret (at least 32 characters)
```

The secret goes to the client only, the hash into `AUTH_CLIENTS`. The ids `anonymous`, `triple-mutation-token` (the removed token's, in older audit lines) and `system` are HD's own and cannot be configured. The namespace `urn:healthydata:onedb:meta:` is reserved for HD; writes into it answer `400`. Without any client HD does not start, unless `AUTH_DISABLED=true`, which accepts requests without credentials as an anonymous client holding every scope; it is refused unless `NODE_ENV` is `development` or `test`.

TLS:

| Variable | Meaning |
| --- | --- |
| `TLS_MODE` | `required` (default): HTTPS only. `off`: plain HTTP for `npm run dev` outside Docker and the tests; refused unless `NODE_ENV` is `development` or `test`. |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | The server certificate (leaf, then intermediates) and its key, PEM. HD watches them and serves a renewed certificate without a restart; a replacement it cannot load keeps the current certificate and is logged as an error. |
| `TLS_MIN_VERSION` | `TLSv1.2` (default) or `TLSv1.3`. |
| `TLS_CLIENT_CERT` | Client certificates (mutual TLS), with `TLS_MODE=required`. `off` (default): none asked for. `optional`: a certificate that chains to `TLS_CLIENT_CA_FILE` authenticates the client whose `certificateSubject` is its CN; a CN that names no client answers `401` (no fallback to the bearer credential), a certificate that does not verify is ignored for authentication but reported (Audit warning `certificate-ignored`), and without a certificate the bearer credential applies. `required`: every request outside `/health` and `/docs` needs such a certificate, whatever bearer credential it carries. `AUTH_DISABLED=true` cannot be combined with `required`. |
| `TLS_CLIENT_CA_FILE` | The root that client certificates must chain to (a file path, PEM); required unless `TLS_CLIENT_CERT=off`. HD watches it like the server certificate. |

Database connection (TLS to PostgreSQL, phase 1b.1):

| Variable | Meaning |
| --- | --- |
| `DB_SSL_MODE` | `verify-full` (default): TLS, and PostgreSQL's certificate must chain to `DB_SSL_CA` and name `DB_HOST`. `require`: TLS without verifying the server. `disable`: no TLS, for a local PostgreSQL and the tests. `disable` and `require` are refused unless `NODE_ENV` is `development` or `test`. |
| `DB_SSL_CA` | The root that verifies PostgreSQL's certificate: PEM content or a file path. Required for `verify-full`. |
| `DB_SSL_CERT`, `DB_SSL_KEY` | File paths of HD's client certificate and key; when set, HD presents the certificate (with `require` and `verify-full`). Its CN is the database role (`DB_USER`, `onedb_api` in HD's stack), which PostgreSQL's `pg_hba` method `cert` compares; `DB_PASSWORD` may then be empty, and is still used with `scram-sha-256`. HD watches the files: after a renewal, new work goes to a new connection pool and the previous pool ends when its running work is done. |
| `DB_SSL_SERVERNAME` | Optional name verified against PostgreSQL's certificate instead of `DB_HOST`. Takes effect only when `DB_HOST` is an IP address: node-postgres verifies a DNS name in `DB_HOST` itself. |

`GET /health` reports `authentication.mode` (`enforced` or `disabled`), `tls` (`mode`, `clientCertificates`, and `notAfter` of the certificate it serves) and `database.ssl` (`mode`, and `serverCertificateNotAfter` and `clientCertificateNotAfter` of PostgreSQL's and HD's certificates).

Every log line that names a certificate gives its SHA-256 fingerprint in one form, lowercase hex without colons, as `step certificate fingerprint <file>` prints it: the audit lines; the listener's lines about HD's server certificate, after a renewal and when a replacement cannot be loaded; and the database's lines about HD's client certificate for PostgreSQL, at startup, after a renewal, when a replacement cannot be loaded and when HD cannot connect with the replaced files. Until 2026-12-20 the lines about HD's own certificates printed Node's `AB:CD:…` form.

The `x-triple-mutation-token` header and `TRIPLE_MUTATION_TOKEN` were removed on 2026-10-22: the header grants nothing, and HD refuses to start while `TRIPLE_MUTATION_TOKEN` has a value (`Invalid environment configuration: TRIPLE_MUTATION_TOKEN: removed: …`). Unset it and give the caller a client with `triples:transaction`, plus `shapes:write` to change shapes.

`DB_SSL` was removed on 2026-10-23 in the same way: HD refuses to start while it has a value (`Invalid environment configuration: DB_SSL: removed: …`). Set `DB_SSL_MODE` instead (`DB_SSL=true` was `require`, `DB_SSL=false` was `disable`) and unset `DB_SSL`.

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

Development server (`.env` from `.env.example`, which `npm run dev` needs and loads with Node's `--env-file`, `npm run seed` loads when it exists, and nothing else loads: `NODE_ENV=development`, without which HD runs as production and refuses the settings that follow ([ADR 0011](docs/architecture/adr-0011-fail-closed-without-node-env.md)); plain HTTP on `127.0.0.1` only with `TLS_MODE=off`, a database connection without TLS with `DB_SSL_MODE=disable`, and the development client `hd-dev` with every scope and the secret `development-only-secret-of-the-hd-dev-stack`, which is public and refused unless `NODE_ENV` is `development` or `test`; the warnings about `TLS_MODE=off` and `DB_SSL_MODE=disable` in the log are expected). HD listens on the address `HOST` (default `0.0.0.0`) and the port `PORT` (default `3000`):

```bash
npm run dev
```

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

Swagger:

- UI: `/docs`
- OpenAPI JSON: `/docs/openapi.json`

Every operation of the document declares its success response and the error statuses HD answers with its error payload (not 408, 431 or a 500), each with that one payload ([docs/api/api-layer.md](docs/api/api-layer.md#swagger-and-openapi)).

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
| `scripts/hash-client-secret.ts` | By hand, for a client's secret and its hash ([docs/api/api-layer.md](docs/api/api-layer.md)) |
| `scripts/pki/*.sh` | By the containers of the stack ([docs/operations/pki.md](docs/operations/pki.md)) |

## Running HD outside the development stack

A deployment runs the build, not the development runner ([ADR 0010](docs/architecture/adr-0010-reference-production-image.md)). The repository's `Dockerfile` is the reference image: a consumer builds it from a checkout of HD (`docker build .`), and the Docker stack runs it.

- **Build:** `npm ci`, `npm run build` and `npm run check:build` in a build stage, then `npm prune --omit=dev`. The image holds the production dependencies and `dist/src`: no sources, scripts, fixtures, `.env` or development dependencies (`.dockerignore` lets only what the build needs reach the builder).
- **Start:** `node dist/src/main.js` (`npm start` runs the same), from the directory that holds `node_modules`. In the image Node is the container's first process, so Docker's stop signal reaches HD, which closes its listener and its connection pools and exits.
- **`NODE_ENV=production`:** set by the image, and HD runs as production without `NODE_ENV` too ([ADR 0011](docs/architecture/adr-0011-fail-closed-without-node-env.md)). A deployment must not set `development` or `test` (an `environment:` entry or `docker run -e`): they allow the development switches, which production refuses: `TLS_MODE=off`, `AUTH_DISABLED=true`, a `DB_SSL_MODE` other than `verify-full`, and the development client's public secret.
- **Settings:** from the environment only. HD loads no `.env`; only `npm run dev` and `npm run seed` do.
- **User:** `node`, uid:gid `1000:1000`, not root; the files of the image belong to root, so HD cannot change them. HD must be able to read the key files of its certificates (`TLS_KEY_FILE`, `DB_SSL_KEY`): the stack's certificate sidecars hand them to it with `CERT_OWNER=1000:1000` ([docs/operations/pki.md](docs/operations/pki.md)). The image runs under another user too, since its files are readable by all and HD writes nothing to disk: on a host where uid `1000` is someone's account, give HD a dedicated account with `docker run --user <uid>:<gid>` (Compose: `user:`), and hand the keys to that account.
- **Node version:** the one of `engines` in `package.json`, which is the image's.
- **Schema:** HD does not apply it. A migration step applies `sql/OneDB Postgres.sql` as the owner role before HD starts, on every update, as the stack's `schema` service does.
- **Seed:** none. `npm run seed` needs `NODE_ENV=development` or `test`: the generic fixtures are example data, written straight into the tables past SHACL validation. A development stack that wants them runs the seed under `development`, as the stack's `tools` service does.
- **After a crash:** HD exits on an error it cannot handle ([Reliability and consistency](#reliability-and-consistency)) and on a configuration it refuses at startup. A supervisor starts it again: a container restart policy (`restart: unless-stopped`) or systemd.
- **Several processes:** several HD processes may serve one database, as long as only HD writes the triples; the owner's erasure procedure ([docs/operations/erasing-values.md](docs/operations/erasing-values.md)) is the one exception. The validation lock serializes their validated writes ([Limits on waiting](#limits-on-waiting)), and with incremental validation each process sees from a fingerprint of the stored shapes when another has changed them ([docs/architecture/incremental-validation.md](docs/architecture/incremental-validation.md#several-hd-processes-on-one-database)).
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
   - `ca`: the stack's certificate authority (step-ca)
   - `ca-fingerprint`: writes the fingerprint of the CA's root certificate for the sidecars, which check the root against it, and exits
   - `postgres`: PostgreSQL with TLS; it publishes no port
   - `api`: HD's reference image on `https://localhost:3000` (`HD_PUBLISHED_PORT` in `.env` chooses another port). Compose builds it with `--build`, after every change to the working copy; without it, it starts the image it built before, and a stack from before the reference image then stops at once (`package.json` not found)
   - `tools`: HD's development tools, the build stage of the image with HD's settings; seeds the generic fixtures as `onedb_api` under `NODE_ENV=development` on every `up` and exits (`Exited (0)`); HD starts after it. `docker compose run --rm --no-deps tools <command>` runs another of HD's scripts in HD's host group
   - `schema`: the migration step; applies `sql/OneDB Postgres.sql` as `onedb_owner` on every `up` and exits (`Exited (0)`); HD starts after it
   - `api-cert`, `api-db-cert`, `postgres-cert`, `schema-cert`: the certificate sidecars (HD's server certificate, HD's client certificate for PostgreSQL as `onedb_api`, PostgreSQL's server certificate, the schema step's client certificate as `onedb_owner`)
   - `client-cert`: the client certificate of the development client `hd-dev`, in a host group of its own as any caller's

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

The stack is laid out as if the CA, PostgreSQL and HD ran on separate hosts, which is phase 0 of the [authentication plan](docs/architecture/authentication-implementation-plan.md); [docs/operations/pki.md](docs/operations/pki.md) describes the pattern, which consuming applications copy for their own stacks:

- `ca` runs step-ca with its data in the `step_ca_data` volume, under a certificate policy that allows exactly the names of this stack (`CA_POLICY_ALLOW_CN`, `CA_POLICY_ALLOW_DNS`, written into its `ca.json` by `scripts/pki/ca-entrypoint.sh` on every start), so the provisioner password alone cannot mint a certificate for another client. Every certificate holder has a sidecar (`postgres-cert`, `api-cert`, `api-db-cert`, `client-cert`) that fetches the root over the network, checks it against the CA's fingerprint, issues a 24-hour certificate and renews it. After the first start, pin the CA's fingerprint as `CA_FINGERPRINT` in `.env`; this prints it:

```bash
docker compose exec -T ca step certificate fingerprint certs/root_ca.crt
```

- `postgres` initializes the existing OneDB schema through `docker/postgres/initdb/10-onedb-schema.sh`, creates the roles `onedb_owner` (owner of the database and every table) and `onedb_api` (reads, adds rows and deletes triples) through `docker/postgres/initdb/20-onedb-roles.sh` with `sql/OneDB Owner Role.sql` and `sql/OneDB API Role.sql`, and writes a `pg_hba.conf` through `docker/postgres/initdb/30-pg-hba.sh` that accepts TCP connections only over TLS, only from `net-db`, and only for these two roles, each authenticated by its client certificate (method `cert`, no password). The image's bootstrap superuser `onedb` has no line over TCP: use `docker compose exec postgres psql -U onedb -d onedb` for administration. An existing data volume keeps the `pg_hba.conf` and the roles it has; `docs/operations/pki.md` ("PostgreSQL" and "Database roles") shows how to apply newer files to it.
- `schema` applies the schema file as `onedb_owner` on every start of the stack, with the client certificate of `schema-cert`, so a newer HD's schema reaches an existing volume; the role cannot create roles or databases.
- `api` runs HD's reference image ([Running HD outside the development stack](#running-hd-outside-the-development-stack)): NestJS + Fastify on HTTPS with the certificate of `api-cert` (mounted at `/certs`, reloaded on every renewal without a restart), connected to PostgreSQL as `onedb_api` with `DB_SSL_MODE=verify-full` against `/certs/root_ca.crt` and the client certificate of `api-db-cert` (`/certs/db-client.crt`, CN `onedb_api`, moved to a new connection pool on every renewal) without a password. Both sidecars hand the key files to the image's user (`CERT_OWNER=1000:1000`). It asks its callers for client certificates of the stack's CA (`TLS_CLIENT_CA_FILE=/certs/root_ca.crt`). Its health check calls `/health` over HTTPS, without a client certificate, and verifies the certificate against `/certs/root_ca.crt`.
- `tools` runs `npm run seed` idempotently for the generic fixtures, from the image's build stage with HD's settings and database certificate, under `NODE_ENV=development`.
- there are no projections or screen-specific helper layers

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
- `dtIri`
- `dtTypedLiteral`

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

## Out of scope

- domain-specific EHR endpoints in the core API
- screen models or composition endpoints
- extending the storage model with extra tables, other than a typed value table or lookup table for a new RDF term kind or datatype ([ADR 0002](./docs/architecture/adr-0002-one-table-per-rdf-term-kind.md))
- heavy ORM abstraction over OneDB

Decisions are indexed in [docs/architecture/README.md](./docs/architecture/README.md); open work and open decisions are GitHub issues.

## Core API boundaries

What belongs in the core API:

- generic triple storage and retrieval over `Triples`, `valueList`, `dataTypes` and the existing `dt*` tables with their lookup tables
- generic mapping of RDF-like terms to typed values
- generic validation and shape resolution patterns
- OpenAPI contracts for generic endpoints

What falls outside it:

- screen-oriented endpoints
- view assemblers
- domain-specific runtime use cases
- separate endpoint families for substantive interpretations such as datasets, specifications or mappings

Authentication and authorization follow [ADR 0001](docs/architecture/adr-0001-authentication-and-authorization.md): the API authenticates service clients and enforces coarse scopes; end-user authorization belongs to the application API that owns the data model. The implementation plan is in [`docs/architecture/authentication-implementation-plan.md`](docs/architecture/authentication-implementation-plan.md).

## Licence

Copyright (C) 2026 SynArch

HealthyData is free software, licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`); the text is in [`LICENSE`](./LICENSE). Whoever offers a modified version to users over a network has to offer them its source. The decision is [ADR 0007](docs/architecture/adr-0007-agpl-3-0-only.md).
