# E2E Bootstrap Hardening

## Summary

This change set makes the OneDB e2e test database and schema bootstrap more robust for repeated runs on Linux and in CI, without extending the existing PostgreSQL storage model.

The test helpers now explicitly ensure that the test database exists, then apply the existing `sql/OneDB Postgres.sql` idempotently, and validate that the core of the OneDB schema is available before tests reset or write.

## Changes included

- `tests/onedb-test-db.ts`
  - Linux-compatible bootstrap added that first creates the test database through `pg` if it is missing
  - fallback to the maintenance databases `postgres` and `template1` added for CI environments
  - idempotent schema application extended with a guard on `dataTypes`, `valueList` and `Triples`
  - the reset logic keeps `dataTypes` as reference data and resets only the mutable OneDB tables
- `tests/onedb-values.e2e-spec.ts`
  - the e2e suite now explicitly bootstraps the test database first
- `tests/onedb-triples.e2e-spec.ts`
  - the e2e suite now explicitly bootstraps the test database first
- `tests/triples-api.e2e-spec.ts`
  - the e2e suite now explicitly bootstraps the test database first
- `README.md`
  - documentation added on the repeatable e2e bootstrap and the schema objects in use

## Schema objects in use

- `dataTypes`
- `valueList`
- `Triples`
- `dtTinyInt`
- `dtSmallInt`
- `dtInt`
- `dtBigInt`
- `dtNumeric`
- `dtFloat`
- `dtReal`
- `dtDate`
- `dtDateTime`
- `dtChar`
- `dtVarChar`
- `dtNChar`
- `dtNVarChar`
- `dtNVarCharMax`
- `dtBit`
- `dtBinary`
- `dtVarBinary`

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run test:e2e`
- `npm run test`

## Remarks

- No new storage tables or migrations were added; persistent storage stays strictly within the existing OneDB schema.
- The bootstrap uses only Node.js, TypeScript and PostgreSQL connections through `pg`, and therefore stays Linux-compatible.
