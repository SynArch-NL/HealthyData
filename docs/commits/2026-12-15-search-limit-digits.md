# The limit of the subject search accepts only an integer

## Summary

Issue [#193](https://github.com/SynArch-NL/HealthyData/issues/193). The body `limit` of `POST /triples/subjects/search` was converted with `@Type(() => Number)` before it was checked, so `"0x10"` gave a page of 16, `"1e3"` one of 1000, `" 5 "` and `"+5"` one of 5, and `true` one of 1. It now follows the rule of the query of `GET /triples` (#187): a JSON integer, or a string of decimal digits with leading zeros allowed; anything else answers `400` naming `limit`.

## Changes included

- `src/api/triples/triples.contracts.ts`: `SubjectGraphSearchDto.limit` uses the `decimalDigits` transform of `TripleQueryDto` instead of `@Type(() => Number)`, and its OpenAPI schema is an `integer` with a description that names the accepted string form. The request mapper already refused these values; it stays the second line.
- `tests/triples.request-mapper.spec.ts`: the DTO and the mapper refuse the inputs of the issue and further non-integers (booleans, an array, an object, a fraction), and take `10`, `"010"` and a missing limit.
- `tests/triples-offset.e2e-spec.ts`: the same through HTTP, `400` naming `limit`, and paging with `1`, `"01"` and no limit as before.
- `README.md`, `docs/api/api-layer.md`: the form of the limit.

## Verification

- With `@Type(() => Number)` put back, 13 of the new tests fail; with the change they pass.
- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite.

## Remarks

- Own review (one reviewer per lens: correctness and edge cases, security, tests and documentation; then a separate refutation): the OpenAPI schema did not say that a string of decimal digits is accepted, fixed with a description. The same defect on `minCount` and `maxCount` of the legacy shape route predates this change and is [#200](https://github.com/SynArch-NL/HealthyData/issues/200).

- Decision of the issue: a string of decimal digits stays accepted, as it was before and as `GET /triples` takes it, so a client that sends `"10"` is not broken; only what is not decimal digits is refused.
