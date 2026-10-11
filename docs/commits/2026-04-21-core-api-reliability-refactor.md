# Core API Reliability Refactor

## Summary

This change set performs a technical review refactor of the generic OneDB core API without extending the functional scope and without extending the existing PostgreSQL storage model.

The focus is on reliability, maintainability and a clearer architectural separation within the same generic triple-based runtime.

## Changes included

- `src/common/filters/all-exceptions.filter.ts`
  - handled `HttpException` responses with `5xx` are now logged as handled warnings instead of as unhandled crashes
  - unexpected exceptions keep error logging
- `src/common/errors/http-error.util.ts`
  - shared helper added for consistent extraction of HTTP error messages and status codes
- `src/infrastructure/onedb-triples/triple-rdf-semantics.util.ts`
  - shared RDF metadata resolution added for triple reads and subject graph reads
- `src/infrastructure/onedb-triples/triple.service.ts`
  - duplication in batch error mapping removed
  - duplication in RDF metadata reading removed
- `src/validation/shacl/onedb-subject-graph.repository.ts`
  - now uses the same shared RDF metadata helper as the triple read layer
- `src/infrastructure/onedb-triples/triple.repository.ts`
  - typing of the SQL parameters for `limit` and `offset` tightened to numeric values
- `src/api/validation/validation.request-mapper.ts`
  - shape input validation tightened so `minCount` may not exceed `maxCount`
- `README.md`
  - reliability, consistency risks and runtime boundaries recorded more explicitly
- `docs/architecture/core-api-boundaries.md`
  - responsibilities of the core API further tightened
  - explicitly recorded what the core API deliberately does not solve within the existing OneDB model
- `tests/`
  - regression tests added for exception logging, shape count validation and preserving the status code of batch failures
  - repository tests adapted to the tightened typing

## Schema objects in use

This iteration stays strictly within the same OneDB schema objects:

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

## Verification

Run locally and passed:

- `npm run typecheck`
- `npm run build`
- `npm run test`

## Remarks

- No new storage tables, views or projection layers were added.
- The core API stays generic and storage-agnostic by design; OneDB/PostgreSQL remains only the concrete adapter in this repository.
- Because of the polymorphic model, integrity between `valueList.valueId` and the relevant `dt*` table remains partly a runtime responsibility of the read, service and validation logic.
