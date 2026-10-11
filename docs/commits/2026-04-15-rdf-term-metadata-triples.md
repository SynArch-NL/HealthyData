# RDF Term Metadata Triples

## Summary

This change set makes the API record the RDF term kind and literal datatype persistently within the existing OneDB PostgreSQL schema, without adding new storage tables.

Besides the main triple, the backend now registers additional metadata triples in `Triples`, so `iri` versus `literal` and explicit datatypes such as `xsd:anyURI` or `xsd:dateTime` remain distinguishable after storage as well.

## Changes included

- `src/api/triples/`
  - RDF-native input further developed through Turtle-like `term` parsing and structured RDF input
  - response contract extended with `rdfTermType`, optionally `rdfDatatype`, and `rdfTerm`
- `src/infrastructure/onedb-triples/`
  - triple types extended with explicit RDF semantics
  - the service now writes additional metadata triples for the term kind and datatype
  - helper added for fixed metadata predicates and component URI conventions
- `src/infrastructure/onedb-values/`
  - the existing typed-value infrastructure remains leading for storage in `valueList` and `dt*`
  - `dtDateTime` remains supported for explicit `xsd:dateTime` literals
- `tests/`
  - unit and e2e tests extended for metadata triples, RDF term round-tripping and API responses
- `README.md`
  - documentation updated for the metadata triple convention within the existing OneDB schema

## Schema objects in use

- `Triples`
- `valueList`
- `dataTypes`
- `dtTinyInt`
- `dtSmallInt`
- `dtInt`
- `dtBigInt`
- `dtNumeric`
- `dtDateTime`
- `dtChar`
- `dtVarChar`
- `dtNChar`
- `dtNVarChar`
- `dtNVarCharMax`
- `dtBit`

## Metadata Convention

For new writes the API registers extra triples on top of the main triple:

- component URI -> `urn:healthydata:onedb:meta:rdf-term-kind` -> `urn:healthydata:onedb:meta:rdf-term-kind:iri|literal`
- component URI -> `urn:healthydata:onedb:meta:rdf-datatype` -> datatype IRI such as `http://www.w3.org/2001/XMLSchema#dateTime`

This metadata, too, is stored exclusively through `Triples`, `valueList`, `dataTypes` and the existing `dt*` tables.

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Remarks

- Persistent storage stays strictly within the existing OneDB PostgreSQL schema.
- The solution stays Linux-compatible: Node.js, TypeScript, NestJS, Fastify and PostgreSQL without a heavy ORM.
- Older triples without this metadata remain readable; the read layer uses a limited fallback inference for them.
