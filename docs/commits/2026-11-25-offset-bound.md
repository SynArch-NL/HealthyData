# A huge offset on GET /triples answers 400

## Summary

Issue [#173](https://github.com/SynArch-NL/HealthyData/issues/173). `offset` on `GET /triples` was validated as a non-negative integer with no upper bound:

- above PostgreSQL's `bigint` (`9223372036854775808`) it reached PostgreSQL and answered `500` (SQLSTATE 22003);
- `1e21`, which JavaScript writes as `"1e+21"`, did the same (SQLSTATE 22P02);
- a value above 2^53 was silently rounded (`9007199254740993.5` paged from `9007199254740994`).

`offset` is now at most `Number.MAX_SAFE_INTEGER` (`TRIPLE_MAX_OFFSET`). The DTO refuses a larger value with `400` "offset must not be greater than 9007199254740991". The request mapper's second line (`resolveOffset`) refuses it too, for a caller without the `ValidationPipe`, and also catches a string that `parseInt` rounds. An offset within the bound pages as before.

## Changes included

- `src/infrastructure/onedb-triples/triple.types.ts`: `TRIPLE_MAX_OFFSET`, next to the other paging constants.
- `src/api/triples/triples.contracts.ts`: `@Max(TRIPLE_MAX_OFFSET)` and `maximum` in the OpenAPI description of `offset`.
- `src/api/triples/triples.request-mapper.ts`: `resolveOffset` checks the upper bound.
- `tests/triples-offset.e2e-spec.ts` (new):
  - The steps of the issue, one above the bound, and a decimal above it, each through the HTTP route: `400` with the DTO's message.
  - Paging within the bound, up to the bound itself.
  - The mapper's own check for a number and a string above the bound.
- `docs/api/api-layer.md` ("Query input"): the bound of `offset`.

## Verification

- With `main`'s code the new test reproduced the issue: both steps answered `500`, and the values above 2^53 answered `200` with a rounded offset.
- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 74 files, 812 tests.
- Without `@Max` the four HTTP cases fail; without the mapper's bound its two cases fail.

## Remarks

- The own review is still to come.
