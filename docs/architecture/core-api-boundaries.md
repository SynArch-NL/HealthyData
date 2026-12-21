# Core API Boundaries

This document defines what the generic OneDB core API should and should not do. The core remains a service layer on top of a triple-oriented model. The concrete implementation in this repository uses PostgreSQL and the existing OneDB schema, and a value in a response names the typed value table that holds it (`dataType`, `dataTypeId`); beyond that, the API concepts themselves should not be tied to exactly that runtime.

## OneDB schema objects in use

The source of truth is [`sql/OneDB Postgres.sql`](../../sql/OneDB%20Postgres.sql).

Persistent storage in this repository remains strictly limited to the existing OneDB tables:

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

The core API adds no new storage tables, materialized views or domain-specific storage structures, other than a typed value table or lookup table for a new RDF term kind or datatype ([ADR 0002](adr-0002-one-table-per-rdf-term-kind.md)). New logic is handled in services, mapping and validation. Decisions are indexed in [README.md](README.md).

The typed-value layer always writes through:

1. the correct `dt*` table
2. `valueList(dataTypeId, valueId)`
3. optionally `Triples`, when the value is part of a triple

`subjectId`, `predicateId` and `objectId` always refer to `valueList.id`. [docs/api/api-layer.md](../api/api-layer.md#datatypes-and-their-tables) gives the table of each datatype.

Each value is stored once per `dt*` table and reused. Fixed-size values are unique through a btree constraint (`uq_<table>_value`). Variable-length values (`dtDecimal`, `dtInteger`, `dtString`, `dtBinary`, `dtIri`) are unique through an exclusion constraint over a hash index (`ex_<table>_value`); a typed literal is unique within its datatype through a unique index on `("datatypeId", md5("value"))`, and a language-tagged literal within its language through one on `("languageTagId", md5("value"))`. The hash and the digest serve the same purpose: a btree index entry in PostgreSQL is limited to 2704 bytes, which would refuse longer texts and binary values. A hash index stores only a hash code and compares the values themselves, so long values are limited only by the request body limit, and an `xsd:decimal` or `xsd:integer` also by PostgreSQL's `numeric` limits (see [docs/api/api-layer.md](../api/api-layer.md#triple-input)).

`sql/OneDB Postgres.sql` refuses a database from before the split into one table per RDF term kind (2026-10-26) and names the version that still converts it, if there is one.

## Responsibilities of the core API

The following responsibilities explicitly belong in the generic core API:

1. Offering generic HTTP contracts for triples and generic validation.
2. Mapping RDF-like terms to storage in `valueList` plus the relevant `dt*` table.
3. Performing triple writes and reads through `Triples`, without hard-coding domain models.
4. Offering generic query, filter and pagination patterns over triples.
5. Validating every write with SHACL Core against shapes that are stored as triples in the same store, without domain-specific shapes or a schema registry.
6. Offering a non-mutating audit of the complete dataset and the capabilities and limits of the validation.
7. Keeping the legacy JSON shape adapters working on the same engine, with shape summaries and subject graphs supplied through repository-like contracts.
8. Guarding transaction boundaries for composite writes across `dt*`, `valueList` and `Triples`.
9. Performing read-time integrity checks when `valueList` or `Triples` references no longer point consistently to the existing OneDB tables.
10. Translating errors and logging generically, without leaking storage details into HTTP observability.
11. Publishing OpenAPI/Swagger contracts for the generic endpoints.
12. Limiting persistence choices to the existing OneDB schema and leaving semantic interpretation to the layers above the core.

## What explicitly falls outside the core API

The following responsibilities explicitly fall outside this generic core API:

1. Screen-oriented endpoints or UI-optimized payloads.
2. View assemblers, read models or screen compositions.
3. Domain-specific runtime use cases such as patient journeys, intake flows or EHR screens.
4. Separate endpoint families for `specification`, `mapping`, `dataset` or other substantively interpreted triple collections.
5. Mandatory domain typing in generic predicates; contextual typing belongs in SHACL or shape-like validation.
6. Validation beyond SHACL Core (SHACL-SPARQL, SHACL-JS, SHACL-AF, imports, recursive shapes) and RDFS or OWL inference beyond the `rdfs:subClassOf` semantics that SHACL Core itself uses.
7. Workflow or process orchestration across multiple screens, user roles or use-case-specific transactions.
8. New persistent helper layers such as metadata tables, projection tables or cache tables.

## Runtime boundaries

The codebase maintains the following interfaces:

- Controllers stay generic and speak only in terms of triples, shapes and validation.
- `CoreValidationService` validates RDF terms (`CoreTriple`); it does not know OneDB tables. `CoreDatasetRepository` is the adapter that reads OneDB rows into RDF terms, for both full and targeted reads; the table that holds a value gives its term kind and datatype (ADR 0002).
- The legacy JSON shape adapters (`SubjectShapeValidationService`, `ShapeResolutionService`) read through the contracts `SubjectGraphRepository` and `ShapeCatalog`, and take every verdict from `CoreValidationService`.
- OneDB/PostgreSQL-specific SQL stays in concrete adapters and repositories.
- The mapping from a stored value to its RDF term (`inferRdfSemanticsFromStoredValue`) is the one place that knows which table holds which term kind; readers do not duplicate it.
- The API logic may know that it works with triples and typed values, but does not need to know that only PostgreSQL is possible.
- Batch error mapping uses one shared helper, so request mapping and runtime processing follow the same status and message rules.

## Validation contracts

- `CoreDatasetRepository` (`src/validation/shacl/core-dataset.ts`)
  - supplies the stored dataset, or a targeted part of it for incremental validation, as RDF terms
  - computes the shape fingerprint; the same module computes the state hash of affected subject graphs for `POST /triples/transaction`
- `ShapeCatalog` (legacy adapters)
  - supplies shape summaries in the JSON shape format to the shape resolution layer
  - its implementation, `ShapeRepository`, reads them from the stored shapes; no shape comes from code or configuration
- `SubjectGraphRepository` (legacy adapters)
  - supplies the graph of one subject to the legacy JSON shape adapters
  - its implementation, `OneDbSubjectGraphRepository`, reads it from the stored triples
  - shields the OneDB/PostgreSQL read details from that logic

The concrete implementations in this repository read exclusively from `Triples`, `valueList`, `dataTypes` and the existing `dt*` tables with their lookup tables.

## What the core API explicitly does not solve

The generic core API does not repair the polymorphic storage model with new storage structures. Therefore:

- because of the polymorphic design, `valueList.valueId` cannot be enforced with an ordinary foreign key to all `dt*` tables at once
- no extra tables are added to normalize `valueList.valueId` relationally after all
- integrity between `valueList` and the relevant `dt*` table therefore remains partly a runtime responsibility of the read and validation layer
- `Triples.subjectId`, `Triples.predicateId` and `Triples.objectId` are foreign keys to `valueList`, but the semantic correctness of those references remains a responsibility of the service and validation layer
- use-case-specific repair actions, cleanup jobs or domain-specific consistency rules fall outside this core layer
