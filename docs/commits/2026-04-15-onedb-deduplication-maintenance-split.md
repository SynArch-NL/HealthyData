# OneDB Deduplication And Maintenance Script Split

## Summary

This change set minimizes the storage of RDF terms and triples within the existing OneDB PostgreSQL schema and splits maintenance logic off from the base schema definition.

The write path now reuses existing values from `valueList` and the relevant `dt*` tables, unique constraints prevent new duplicates, and race conditions fall back to a lookup in a controlled way. At the same time, cleaning up historically created duplicates has been moved to a separate maintenance script, so `sql/OneDB Postgres.sql` contains only the schema setup, constraints and indexes.

## Changes included

- `sql/OneDB Postgres.sql`
  - unique constraints added for the relevant `dt*` tables, `valueList("dataTypeId", "valueId")` and `Triples("subjectId", "predicateId", "objectId")`
  - deduplication of existing data removed from the base schema
- `sql/OneDB Deduplicate Existing Values.sql`
  - new maintenance script added to canonicalize and clean up previously created duplicates in `dt*`, `valueList` and `Triples`
- `src/infrastructure/onedb-values/`
  - lookup-first storage path added for reusing existing RDF terms
  - insert logic extended with a conflict-resistant fallback on unique constraints
- `src/infrastructure/onedb-triples/triple.repository.ts`
  - triple storage now uses conflict-resistant upsert semantics to prevent duplicate triples
- `src/infrastructure/db/`
  - SQLSTATE and constraint information remains available for targeted error handling
- `tests/`
  - unit and e2e tests extended for reusing existing values and triples
- `README.md`
  - documentation added on deduplication guarantees and the separation between the schema and maintenance scripts

## Schema objects in use

- `Triples`
- `valueList`
- `dataTypes`
- `dtTinyInt`
- `dtSmallInt`
- `dtInt`
- `dtBigInt`
- `dtNumeric`
- `dtFloat`
- `dtReal`
- `dtDate`
- `dtDateTime`
- `dtDateTime2`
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
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Remarks

- Persistent storage stays strictly limited to the existing OneDB storage model.
- For existing databases with historical duplicates, the maintenance script must be run first, and only then the schema update with unique constraints.
- The core API stays semantically neutral; the storage optimization introduces no domain-specific routes or extra storage structures.
