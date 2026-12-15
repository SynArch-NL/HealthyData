# The sh:in values of a legacy shape take only known kinds

## Summary

Issue [#174](https://github.com/SynArch-NL/HealthyData/issues/174). The `in` values of the legacy shape route `POST /validation/subjects/:subjectValueListId` (`ShapeAllowedValueDto`) were checked more loosely than triple components. An unknown `type` or `termType` passed the pipe and gave an `InViolation` with `200`. The request mapper also turned every `Error` of the parser into a `400` that carried its text, a `TypeError` included. Now the DTO takes the kinds of `TripleComponentDto`, and the mapper turns only the parser's `BadRequestException` into the `400` of a shape property in-value.

## Changes included

- `src/api/validation/validation.contracts.ts`: `type` is `@IsIn(TRIPLE_RAW_DATATYPES)` and `termType` is `@IsIn(RDF_TERM_TYPES)`. Their OpenAPI enums come from the same lists, so the copied list of datatypes is gone.
- `src/api/validation/validation.request-mapper.ts`: `toAllowedValueDefinition` rethrows anything but a `BadRequestException`. The global exception filter answers it with `500`, without its text.
- `tests/triple-input.e2e-spec.ts`: an unknown `type` and an unknown `termType` answer `400` naming the field, and known ones do not.
- `tests/validation.request-mapper-errors.spec.ts`: with a parser that throws a `TypeError`, the mapper rethrows it instead of turning it into a `400`; that the filter answers such an error with `500` and without its text is tested in `tests/common/all-exceptions.filter.spec.ts`.
- `docs/api/api-layer.md`, "Validation API": the members of `sh:in` take the kinds of a triple component.

## Verification

- With the DTO and the mapper of `main` put back, the three new tests fail; with the change they pass.
- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite.

## Remarks

- Own review (one reviewer per lens: correctness and edge cases, security, tests and documentation; the two findings were checked against the code before they were fixed): the first branch of this change committed a symbolic link to a local `node_modules`, so the change was made again on a clean branch; and the title of the mapper test claimed the `500`, which the filter's own test covers, so the title now says what the test shows.

- The legacy validation layer is to be removed (#139). This change only closes the gap until then.
