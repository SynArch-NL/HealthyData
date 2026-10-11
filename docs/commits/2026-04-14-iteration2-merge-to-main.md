# Iteration2 Merge To Main

## Summary

This commit documents the functional completion of `iteration2` before the branch is merged into `main`.

`iteration2` delivers an elaborated typed-value infrastructure on top of the existing OneDB PostgreSQL schema, without extending the storage model. The branch adds central datatype mapping, transactions, read/write services, tests and documentation, and refines the family choice for integer, text and numeric storage.

## Iteration commits included

- `fd34b54` — `Add OneDB typed value infrastructure`
- `e6867ae` — `Refine OneDB typed value family mapping`

## Functional outcome of the merge

After the merge into `main` the backend contains:

- typed-value storage through existing OneDB tables such as `valueList`, `dtTinyInt`, `dtSmallInt`, `dtInt`, `dtBigInt`, `dtNumeric`, `dtChar`, `dtVarChar`, `dtNChar`, `dtNVarChar`, `dtNVarCharMax` and `dtBit`
- best-fit integer storage based on the concrete value
- best-fit text storage within the existing char/varchar/nchar/nvarchar family
- explicit numeric storage through `dtNumeric`
- a cleaned-up PostgreSQL schema variant in which `dtDecimal` only remains as a legacy comment
- unit tests and integration tests that verify the typed-value round trips against the OneDB schema

## Verification

The relevant checks for this iteration were run locally and passed:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Remarks

- The merge is intended as the functional completion of iteration 2.
- The backend code no longer actively refers to `dtDecimal`.
- The next logical step after this merge is a service layer on top of `Triples`, so typed values can be used directly in subject-predicate-object flows.
