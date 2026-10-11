# Triples Query Validation And Lightweight Reads

## Summary

This change set further develops the generic OneDB triples API without extending the existing PostgreSQL storage model.

The query layer now validates semantic filter pairs at the DTO level, so incomplete combinations such as `subjectType` without `subjectValue` are rejected earlier and more consistently. In addition, the OneDB e2e bootstrap has been made more robust for environments without PostgreSQL, so integration suites can skip themselves cleanly instead of failing hard on setup and teardown steps.

At the same time the read layer has been extended with an optional `includeMetadata=false` mode for `GET /triples`, so collection reads can stay lighter when RDF term metadata is not needed. The tests now also explicitly cover metadata invariants: repeated writes must not build up extra metadata triples next to the already deduplicated main triple.

## Changes included

- `src/api/triples/`
  - `TripleQueryDto` extended with contract-level pair validation for semantic filters
  - optional `includeMetadata` query flag added to the public contract
  - controller description updated for lightweight collection reads
  - request mapper made defensive for boolean query strings such as `includeMetadata=false`
- `src/validation/optional-field-pair.validator.ts`
  - reusable validator added for optional field pairs
- `src/infrastructure/onedb-triples/`
  - filter input extended with `includeMetadata`
  - the query read path can now skip metadata expansion for lighter responses
- `tests/onedb-test-db.ts`
  - readiness helper added for clean e2e skip decisions when the PostgreSQL bootstrap is missing
- `tests/`
  - e2e suites hardened with readiness guards and safe teardown
  - API and service tests extended for `includeMetadata=false`
  - invariant tests added that enforce that repeated triple writes introduce no extra RDF metadata triples
  - helper spec added for the bootstrap readiness path

## Schema objects in use

- `dataTypes`
- `valueList`
- `Triples`
- `dtString`
- `dtBoolean`
- `dtDateTime`
- the other active `dt*` tables already used by the typed-value and triples infrastructure

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm test`
- targeted suites for:
  - `tests/triples-api.e2e-spec.ts`
  - `tests/onedb-triples.e2e-spec.ts`
  - `tests/onedb-triples/triple.service.spec.ts`
  - `tests/triples.request-mapper.spec.ts`
  - `tests/onedb-test-db.spec.ts`

## Remarks

- Persistent storage stays strictly within the existing OneDB schema; no new storage tables or migrations were added.
- `includeMetadata=false` currently applies only to collection reads through `GET /triples`; reads of a single triple remain fully expanded.
- The expected error log from `health.e2e-spec.ts` in the negative health case remains visible in the test output, but is not a failing test.
- The next logical step is cursor pagination next to `limit/offset`, followed by batch creation for triples.
