# The minCount and maxCount of a legacy shape accept only an integer

## Summary

Issue [#200](https://github.com/SynArch-NL/HealthyData/issues/200). The `minCount` and `maxCount` of a property in the JSON shape of `POST /validation/subjects/:subjectValueListId` were converted with `@Type(() => Number)` before they were checked, so `"0x10"` became `sh:minCount 16`, `"1e3"` 1000, `true` 1 and `""` 0, and the client got a verdict against a constraint it had not written. They now follow the rule of the subject search's `limit` (#193): a JSON integer, or a string of decimal digits with leading zeros allowed; anything else answers `400` naming the field.

## Changes included

- `src/validation/decimal-digits.transform.ts`: the rule, moved out of `triples.contracts.ts`, so that the query, the subject search and the legacy shape share one function.
- `src/api/validation/validation.contracts.ts`: both counts use that transform, and their OpenAPI type is `integer` with a description that names the accepted string form.
- `src/api/validation/validation.request-mapper.ts`: applies the same rule as a second line, which also covers `null`, and compares the two counts after it.
- `tests/legacy-shape-counts.e2e-spec.ts`: the refused inputs through HTTP for both fields, and the verdicts with integers, decimal digits and no count.
- `tests/validation.request-mapper.spec.ts`: the same for the DTO and the mapper apart.
- `docs/api/api-layer.md`: the form of the counts.

## Verification

- With `@Type(() => Number)` put back on the two fields, 23 of the new tests fail; with the change they pass.
- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite.

## Remarks

- `null` answered `400` before this change too, from the check of the shapes graph (`Invalid SHACL count minCount`); it is now refused by the mapper, before the validation lock is taken.
- A JSON integer from `1e21` up still answers that `400` of the shapes graph, because its decimal form has an exponent.
