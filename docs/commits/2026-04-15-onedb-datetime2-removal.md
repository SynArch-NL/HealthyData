# OneDB PostgreSQL DateTime2 Removal

## Summary

This change set removes `dtDateTime2` from the PostgreSQL variant of the OneDB schema.

The original T-SQL port kept both `datetime` and `datetime2`, but in this PostgreSQL implementation both ended up as `timestamp without time zone`. That made `dtDateTime2` functionally redundant next to `dtDateTime`. From now on the backend uses only `dtDateTime` as the active datetime storage.

## Changes included

- `sql/OneDB Postgres.sql`
  - `dtDateTime2` table definition removed
  - `dataTypes` seed for `dtDateTime2` removed
  - unique-constraint loop cleaned up so `dtDateTime2` is no longer treated as an active schema object
  - type comment changed from `datetime/datetime2` to only `datetime`
- `sql/OneDB Deduplicate Existing Values.sql`
  - `dtDateTime2` removed from the maintenance list of active `dt*` tables
  - the corresponding `dataTypeId` mapping cleaned up
- `tests/onedb-test-db.ts`
  - test reset cleaned up so it no longer refers to `dtDateTime2`

## Schema objects in use

- `dataTypes`
- `dtDateTime`
- `valueList`
- `Triples`

## Verification

The following checks were run locally:

- `npm run typecheck` ✅
- `npm run build` ✅
- `npm run test` ⚠️ not fully green; the suite shows inconsistent e2e failures outside the direct scope of this change
- `npm run test:e2e` ⚠️ not fully green; the suite shows an existing/inconsistent test failure outside the direct scope of this change

## Remarks

- Persistent storage stays strictly within the existing OneDB PostgreSQL schema.
- No new storage tables were added.
- The NestJS/Fastify runtime code already used `dtDateTime` exclusively, which makes this change mainly a schema and reference cleanup.
