# Generic Validation And Shape Repository

## Summary

This change set further extends the generic OneDB core API with generic validation and retrieval patterns, without extending the existing PostgreSQL storage model.

The backend now supports explicit validation endpoints for subject graphs, expanded retrieval routes on `subject` and `subject + predicate`, and a first `ShapeRepository` abstraction that can combine shape definitions from code/config and from triples. This keeps the core logic storage-agnostic, while the architecture is prepared for a next step in which SHACL shapes can be fully managed and resolved as triples.

Supported in this iteration:

- generic subject validation against an explicitly supplied shape definition
- generic subject validation against resolved shapes
- generic shape inspection for a subject
- expanded retrieval on `subject`
- expanded retrieval on `subject + predicate`
- triple-backed shape read logic for the pragmatic SHACL subset
- `sh:nodeKind` and `sh:in` within the same pragmatic SHACL MVP

## Changes included

- `src/api/validation/`
  - new generic NestJS validation controller and DTO contracts added
  - public routes added for explicit validation, resolved validation and shape inspection
- `src/api/triples/`
  - generic expanded retrieval routes added for `subject` and `subject + predicate`
  - Swagger contracts extended for the new retrieval patterns
- `src/validation/`
  - validation module extended so the validation API is part of the core architecture
  - `ShapeRepository` added as a generic shape abstraction over code/config and triples
  - shape resolution switched to repository-based lookup
  - subject validation service extended for explicit validation, resolved validation and graph building
  - pragmatic support added for `sh:nodeKind` and `sh:in`
- `src/infrastructure/onedb-triples/`
  - write validation stays generically connected to relevant resolved shapes
- `README.md`
  - documentation extended with the generic validation routes, triple-backed shapes, architectural choices and an explicit follow-up point for the known health log
- `tests/`
  - e2e coverage added for expanded retrieval and validation endpoints
  - unit tests added for the repository-based shape read logic
  - existing SHACL tests extended for `sh:nodeKind` and `sh:in`

## Schema objects in use

- `Triples`
- `valueList`
- `dataTypes`
- `dtString`
- `dtBoolean`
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
- `dtBinary`

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run test`
- `npm run build`

Targeted coverage added or extended for:

- `tests/triples-api.e2e-spec.ts`
- `tests/triples-validation.e2e-spec.ts`
- `tests/validation/shacl-validation.service.spec.ts`
- `tests/validation/shape-resolution.service.spec.ts`
- `tests/validation/shape.repository.spec.ts`

## Remarks

- Persistent storage stays strictly within the existing OneDB schema; no new storage tables, migrations or extra metadata tables were added.
- The core API stays generic: no domain-specific datasets, view assemblers or screen models.
- `ShapeRepository` abstracts the source of shapes, so the validation logic does not need to know whether a shape comes from code, config or triples.
- The triple-backed shape read layer stays deliberately pragmatic: no full SHACL parser, no inference and no RDF list parser for `sh:in`.
- The known negative health test still logs an expected `503 ServiceUnavailableException` as `"Unhandled exception"` through `AllExceptionsFilter`; this has been recorded as an explicit follow-up point in the main documentation.
