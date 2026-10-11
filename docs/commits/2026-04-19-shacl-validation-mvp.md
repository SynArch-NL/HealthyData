# SHACL Validation MVP

## Summary

This change set adds a separate generic validation layer on top of the existing OneDB triple storage, without extending the PostgreSQL storage model.

The backend now supports a pragmatic SHACL subset for validating subject graphs. The MVP deliberately focuses on a limited and extensible code model for shape definitions, rather than on a full SHACL parser or extra persistent metadata structures. When relevant shapes are available for a subject, the projected graph is validated during writes. When no shapes are available, the generic triple write remains allowed.

Supported in this iteration:

- `sh:targetClass`
- `sh:path`
- `sh:class`
- `sh:datatype`
- `sh:minCount`
- `sh:maxCount`

## Changes included

- `src/validation/`
  - new `ValidationModule` added for SHACL-related application/service logic
  - pragmatic `ShapeDefinition` and validation types added
  - `ValidationService` added for explicit validation of a subject graph against a shape definition
  - `ShapeResolutionService` added to find relevant shapes based on `rdf:type` and `sh:targetClass`
  - `SubjectShapeValidationService` added as the integration layer between OneDB triples and SHACL validation
  - provider interface added so shape definitions can later also be materialized from triples
  - structured `ValidationFailedException` added for API error responses
- `src/infrastructure/onedb-triples/`
  - `TripleService` now validates writes against relevant SHACL shapes when they are available
  - `all-or-nothing` batch processing validates the final transaction state per affected subject
  - the triples module now explicitly imports the validation module
- `src/infrastructure/onedb-values/`
  - read path made transaction-aware so validation can also judge uncommitted subject graphs within the same transaction
- `src/common/filters/all-exceptions.filter.ts`
  - API errors can now return structured `errors` and `appliedShapeIds` besides `message`
- `src/api/triples/`
  - Swagger texts updated for SHACL validation on create and batch writes
- `README.md`
  - documentation added on the pragmatic SHACL subset, the architectural boundaries and the write path behavior
- `tests/`
  - unit tests added for shape validation and shape resolution
  - e2e tests added for SHACL validation on `/triples` and `/triples/batch`
  - existing `TripleService` tests updated for the new validation dependency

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

Targeted coverage added for:

- `tests/validation/shacl-validation.service.spec.ts`
- `tests/validation/shape-resolution.service.spec.ts`
- `tests/triples-validation.e2e-spec.ts`

## Remarks

- Persistent storage stays strictly within the existing OneDB schema; no new storage tables, migrations or extra metadata tables were added.
- This is deliberately a pragmatic SHACL MVP and not a full SHACL engine.
- In this iteration `sh:class` works on explicit `rdf:type` triples; there is no RDFS/OWL inference.
- The architecture is prepared for a later `ShapeDefinitionProvider` that reads shape definitions dynamically from triples, but automatic triple-backed shape resolution is not yet an active runtime feature.
- The expected error log from `health.e2e-spec.ts` in the negative health case remains visible in the test output, but is not a failing test.
