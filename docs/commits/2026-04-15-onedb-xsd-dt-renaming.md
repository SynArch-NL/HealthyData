# OneDB XSD Datatype Table Renaming

## Summary

This change set aligns the OneDB PostgreSQL variant and the generic API with a new XSD-based `dt*` naming, without extending the persistent storage model.

The backend now uses the active datatype family:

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

The API code has been fully realigned to these new table names and `dataTypes` IDs, so reads, writes, RDF term parsing and tests work consistently on the same OneDB schema again.

## Changes included

- `sql/OneDB Postgres.sql`
  - active `dt*` tables replaced by the new XSD-based set of names
  - `dataTypes` seed changed to IDs `1..13`
  - bootstrap made more robust for existing databases by normalizing datatype rows and column types
- `sql/OneDB Deduplicate Existing Values.sql`
  - maintenance list changed to the new active `dt*` tables
- `src/infrastructure/onedb-values/`
  - central typed-value mapping reworked to the new `dt*` family
  - string/uri storage consolidated on `dtString`
  - boolean storage consolidated on `dtBoolean`
  - support added for `short`, `int`, `long`, `decimal` and `time`
- `src/infrastructure/onedb-triples/`
  - triple datatype set extended with the new explicit integer family and `time`
  - RDF semantics and fallback inference adapted to `dtShort`, `dtInteger`, `dtString`, `dtBoolean`, and so on
- `src/api/triples/`
  - RDF parser and OpenAPI contract extended to `xsd:short`, `xsd:int`, `xsd:long`, `xsd:decimal` and `xsd:time`
  - ambiguous string literals now also return explicit errors for time-like lexical forms
- `tests/`
  - unit and e2e tests updated to the new datatype IDs, table names and round-trip expectations
  - the test bootstrap now resets only the new active `dt*` tables
- `README.md`
  - documentation rewritten so the repository description matches the new schema variant

## Schema objects in use

- `Triples`
- `valueList`
- `dataTypes`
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

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run test`
- `npm run build`

## Remarks

- This change migrates the active schema definition and the application layer, but introduces no new storage tables.
- `dtString` is now shared by plain strings, IRI storage and `xsd:anyURI` literals; the RDF term kind and datatype remain distinguished through triples.
- `dtTime` uses PostgreSQL `time`, so time zone information is deliberately not stored persistently there.
