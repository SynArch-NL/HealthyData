# OneDB Typed Values Infrastructure

## Summary

This change set adds a typed-value infrastructure layer on top of the existing OneDB PostgreSQL schema, without introducing new storage tables.

The backend can now store and read back primitive values through the existing OneDB structures `dataTypes`, `valueList` and the relevant `dt*` tables. The choice of the underlying `dt*` table is centralized in code, so the rest of the application does not need to be coupled directly to a specific storage table.

## Changes included

- `src/infrastructure/db/database.service.ts`
  - explicit transactions added for write paths
- `src/infrastructure/onedb-values/`
  - new module, mapping, types, repository and read/write services for OneDB typed values
- `src/app.module.ts`
  - typed-values module registered in the application
- `README.md`
  - documentation added on datatype mapping, the schema objects in use and example usage
- `tests/onedb-values/`
  - unit tests added for mapping and services
- `tests/onedb-values.e2e-spec.ts`
  - integration test added against the existing OneDB schema

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Remarks

- Persistent storage stays strictly within the existing OneDB schema.
- The current mapping supports `integer`, `string`, `uri` and `boolean` through `dtInt`, `dtVarChar`, `dtNVarCharMax` and `dtBit`.
- `Triples` is deliberately not extended in this iteration; the next step is the semantic linking of `valueList` records through triples.
