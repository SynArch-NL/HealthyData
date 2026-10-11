# OneDB Triple Repository And Service

## Summary

This change set adds a generic triple infrastructure on top of the existing OneDB PostgreSQL schema, without introducing new storage tables.

The backend can now store RDF-like triples in `Triples`, where `subjectId`, `predicateId` and `objectId` always refer to `valueList.id`. The underlying typed values remain stored in the existing `dt*` tables through the typed-value infrastructure that is already in place.

## Changes included

- `src/infrastructure/onedb-triples/`
  - new module, types, repository and service for generic OneDB triples
- `src/infrastructure/onedb-values/value-storage.service.ts`
  - transactional reuse added so triple creation can perform `valueList` and `Triples` writes atomically
- `src/app.module.ts`
  - triples module registered in the application
- `README.md`
  - documentation added on the schema objects in use, expanded triples and index advice
- `tests/onedb-triples/`
  - unit tests added for repository and service logic
- `tests/onedb-triples.e2e-spec.ts`
  - integration tests added for writes, reads and expanded triple resolution against the existing OneDB schema

## Schema objects in use

- `Triples`
- `valueList`
- `dataTypes`
- `dtTinyInt`
- `dtSmallInt`
- `dtInt`
- `dtBigInt`
- `dtNumeric`
- `dtChar`
- `dtVarChar`
- `dtNChar`
- `dtNVarChar`
- `dtNVarCharMax`
- `dtBit`

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Remarks

- Persistent storage stays strictly within the existing OneDB schema.
- The storage layer stays generic and makes no assumptions about openEHR runtime semantics.
- Both literals and resource-like URI values can be stored as a triple object and read back in expanded form.
