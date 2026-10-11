# OneDB Additional Datatypes

## Summary

This change set extends the generic OneDB API with additional explicit literal datatypes, entirely within the existing OneDB PostgreSQL schema and without adding new storage tables.

Besides the existing `boolean`, `integer`, `numeric`, `dateTime`, `string` and `uri`, the backend now also supports explicit `double`, `float`, `date` and `hexBinary` literals. At the same time `dtVarBinary` has been removed from the active PostgreSQL variant of the schema and from the API code, so binary literals go exclusively through `dtBinary`.

## Changes included

- `sql/OneDB Postgres.sql`
  - `dtVarBinary` removed from the active PostgreSQL schema setup
  - `dataTypes` seed and unique-constraint loop cleaned up
- `sql/OneDB Deduplicate Existing Values.sql`
  - maintenance list cleaned up so `dtVarBinary` is no longer treated as an active schema object
- `src/infrastructure/onedb-values/`
  - typed-value mapping extended with `dtFloat`, `dtReal`, `dtDate` and `dtBinary`
  - validation and normalization added for `double`, `float`, `date` and `hexBinary`
  - read layer extended for a correct round trip of `dtDate` and `dtBinary`
- `src/infrastructure/onedb-triples/`
  - triple types and semantic defaults extended for the extra literal datatypes
  - explicit RDF datatype metadata remains recorded through triples
- `src/api/triples/`
  - RDF parser and OpenAPI contract extended with `xsd:double`, `xsd:float`, `xsd:date` and `xsd:hexBinary`
  - ambiguous literal input now returns explicit errors for date and non-integer numeric forms
- `tests/`
  - unit and e2e tests extended for the new datatype families and for the `dtVarBinary` cleanup
- `README.md`
  - documentation updated for the new datatype mapping and the removal of `dtVarBinary`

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
- `dtChar`
- `dtVarChar`
- `dtNChar`
- `dtNVarChar`
- `dtNVarCharMax`
- `dtBit`
- `dtBinary`

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run test`
- `npm run build`

## Remarks

- `xsd:dateTime` was already actively supported through `dtDateTime`; this change builds on that and documents it more explicitly.
- `xsd:decimal` remains deliberately limited by `dtNumeric numeric(18,0)` and therefore still accepts only whole numbers.
- In this PostgreSQL variant binary literals now go exclusively through `dtBinary`; `dtVarBinary` is no longer used.
