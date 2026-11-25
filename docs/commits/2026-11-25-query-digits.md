# limit and offset on GET /triples accept only decimal digits

## Summary

Issue [#187](https://github.com/SynArch-NL/HealthyData/issues/187). `GET /triples` converted `limit` and `offset` with `Number()` (`@Type(() => Number)`) before any check, so it accepted more than decimal digits:

- `0x10` paged as 16, `0b11` as 3 and `1e3` as 1000;
- `" 5 "` and `+5` paged as 5, and an empty value as 0;
- `1.0000000000000001` paged as 1, and `9007199254740991.4` from the bound that #173 set.

A client that sent a malformed number got a page for a value it did not write, while ids and cursors accept decimal digits only (#126).

`limit` and `offset` now accept decimal digits, leading zeros allowed, in the DTO and in the request mapper. Any other form answers `400` with a message that names the parameter.

## Changes included

- `src/api/triples/triples.contracts.ts`: `TripleQueryDto.limit` and `offset` convert a string of decimal digits to a number (`decimalDigits`). Any other value stays as sent, so `@IsInt()` refuses it with `"<name> must be an integer number"`.
- `src/api/triples/triples.request-mapper.ts`: `parseQueryInteger`, the mapper's second line, takes decimal digits only. It no longer trims spaces or accepts a sign.
- `tests/triples-offset.e2e-spec.ts`:
  - the inputs of the issue, an empty value and a decimal just above the bound, for `limit` and for `offset` through the route: `400` naming the parameter;
  - the paging case now sends its values with leading zeros.
- `tests/triples.request-mapper.spec.ts`: the same inputs against the DTO rules and against the mapper, and leading zeros taken as numbers.
- `docs/api/api-layer.md` ("Query input") and README (the `GET /triples` line): the rule.

## Verification

- With `main`'s code the new tests failed: 17 of them, the eight inputs through the route and the DTO and mapper cases.
- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 78 files, 922 tests.
- Each change below, applied alone, makes tests fail:

  | Change | Failing tests |
  | --- | --- |
  | The DTO converts with `Number()` again | 16 |
  | The DTO takes spaces and a sign | 4 |
  | The mapper trims and takes a sign | 2 |

## Remarks

- An empty `limit` or `offset` now answers `400`; it paged as `0` before, which gave `limit` a `400` from its lower bound but let `offset=` page from the start.
- The `limit` of `POST /triples/subjects/search` comes in a JSON body and is not part of #187; it still uses `@Type(() => Number)` and accepts `"0x10"`, `"1e3"` and `true` (#193).
- A value that is not decimal digits fails `@IsInt()` and, as no number, `@Min()` and `@Max()` as well, so the message joins those three, as it did on `main` for `abc`.
- **Own review:** one reviewer for correctness, edge cases, security, tests and documentation, then a separate refuter. Confirmed and fixed:
  - the space example rendered as `5`;
  - OpenAPI typed `limit` and `offset` as numbers, now integers;
  - two #173 cases passed through the `@Max` message that every non-digit string now gets, and now expect the integer message;
  - this note's name and Remarks.

  The search route's leniency stays outside this change (#193).
