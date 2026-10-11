# OneDB Typed Value Family Refinement

## Summary

This change set further refines the typed-value infrastructure based on the existing OneDB PostgreSQL schema.

Integer storage now chooses the smallest fitting OneDB integer table, text storage chooses the best fitting table within the char/varchar/nchar/nvarchar family, and the numeric family has been simplified to `dtNumeric` only.

In addition, the PostgreSQL schema has been updated so that `dtDecimal` is no longer created as an active schema object. The definition remains as a legacy comment, explaining that this distinction comes from the original T-SQL setup and practically does not exist in PostgreSQL.

## Changes included

- `src/infrastructure/onedb-values/one-db-value.mapping.ts`
  - best-fit mapping added for integer and text families
  - numeric storage simplified to `dtNumeric` only
  - references to `dtDecimal` removed from the active mapping
- `src/infrastructure/onedb-values/one-db-value.types.ts`
  - typed-value type unions cleaned up and aligned with the active storage
- `tests/onedb-values/`
  - unit tests and integration tests extended and adapted to the refined family choices
- `README.md`
  - documentation updated for integer best-fit, text best-fit and numeric-only storage
- `sql/OneDB Postgres.sql`
  - `dtDecimal` commented out as legacy context
  - explanation added of why PostgreSQL standardizes on `dtNumeric` here

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run test`
- `npm run test:e2e`

## Remarks

- The backend no longer actively refers to `dtDecimal`.
- The PostgreSQL schema keeps the historical context of `dtDecimal` only in comments.
- `dataTypes.id = 5` is no longer actively inserted in this PostgreSQL schema.
