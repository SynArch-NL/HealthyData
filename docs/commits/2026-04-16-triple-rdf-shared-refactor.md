# Triple RDF Shared Refactor

## Summary

This change set centralizes shared RDF and lexical logic for the generic OneDB triples API, entirely within the existing OneDB PostgreSQL schema and without adding new storage tables.

`dateTime` normalization and absolute URI validation now go through shared helpers, so the API parser and the OneDB write mapping use exactly the same behavior. In addition, the RDF datatype registry, default semantics and RDF term rendering have been taken out of scattered duplication and brought together in shared modules. The large `triple-rdf-term.ts` has been split into smaller parser and lexical modules while keeping the existing public contract.

## Changes included

- `src/domain/lexical/`
  - shared helpers added for `xsd:dateTime` validation, UTC normalization and absolute URI validation
- `src/domain/rdf/`
  - central RDF datatype registry, default semantics and RDF term rendering added
- `src/api/triples/`
  - `triple-rdf-term.ts` reduced to a compatible facade
  - parser logic split into smaller modules for lexical parsing and RDF term parsing
- `src/infrastructure/onedb-values/one-db-value.mapping.ts`
  - shared `dateTime` and URI validation integrated into the OneDB write path
- `src/infrastructure/onedb-triples/`
  - the triple service now uses the shared RDF semantics and RDF rendering
  - `rdfDatatype` typing tightened to the supported XSD set
- `tests/`
  - mapper, service and value-mapping tests extended for canonical UTC normalization and shared URI validation
  - new direct tests added for the shared lexical and RDF modules

## Schema objects in use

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

The following checks were run locally and passed:

- `npm run typecheck`
- `npm test`

## Remarks

- Persistent storage stays strictly within the existing OneDB schema; no new storage tables or migrations were added.
- `dtDateTime` remains `timestamp without time zone`, so correct UTC normalization in code remains essential.
- The next logical step is contract-level cross-field validation and a more robust e2e bootstrap for environments without PostgreSQL.
