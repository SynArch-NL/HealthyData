# The minCount and maxCount of a legacy shape accept only an integer

## Summary

Issue [#200](https://github.com/SynArch-NL/HealthyData/issues/200). The `minCount` and `maxCount` of a property in the JSON shape of `POST /validation/subjects/:subjectValueListId` were converted with `@Type(() => Number)` before they were checked, so `"0x10"` became `sh:minCount 16`, `"1e3"` 1000, `true` 1 and `""` 0, and the client got a verdict against a constraint it had not written. They now follow the rule of the subject search's `limit` (#193): a JSON integer, or a string of decimal digits with leading zeros allowed; anything else answers `400` naming the field, `null` included, which for that `limit` means the default page.

## Changes included

- `src/validation/decimal-digits.transform.ts`: the rule, moved out of `triples.contracts.ts`, so that the query, the subject search and the legacy shape share one function.
- `src/api/validation/validation.contracts.ts`: both counts use that transform, and their OpenAPI type is `integer` with a description that names the accepted string form.
- `src/api/validation/validation.request-mapper.ts`: applies the same rule as a second line, which also covers `null`, and compares the two counts after it.
- `tests/legacy-shape-counts.e2e-spec.ts`: the refused inputs through HTTP for both fields, and the verdicts with integers, decimal digits and no count.
- `tests/validation.request-mapper.spec.ts`: the same for the DTO and the mapper apart.
- `docs/api/api-layer.md`: the form of the counts. `AGENTS.md`: the mapper's own messages also show for a `null`.

## Verification

- With `@Type(() => Number)` put back on the two fields, 25 of the new tests fail; with the change they pass. With a rule that also takes `"1.0"`, two fail.
- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite.

## Remarks

- `null` now always answers `400`, from the mapper. Before, it did so only for a subject with the shape's `targetClass`, from the check of the shapes graph (`Invalid SHACL count minCount`); another subject got `200` with `TargetClassMismatch`, and an unknown one `404`.
- A count of `1e21` or more, as a JSON integer or as digits, still answers that `400` of the shapes graph for such a subject, because its decimal form has an exponent.
- Own review (one reviewer per lens: correctness and edge cases, security, tests and documentation; then a separate refutation): no defect in the code. Fixed: the two remarks above, which left out the condition on the subject; the comparison with the search limit, which does take `null`; a missing test for `"1.0"`; and the sentence in `AGENTS.md` on the mappers' messages.
