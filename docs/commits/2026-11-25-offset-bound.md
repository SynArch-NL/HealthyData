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
- `tests/triples.request-mapper.spec.ts`:
  - the DTO rule at the bound and one above it;
  - the mapper's own check for a number and a string above the bound.
- `docs/api/api-layer.md` ("Query input"): the bound of `offset`.

## Verification

- With `main`'s code the new test reproduced the issue:
  - both steps answered `500`;
  - `9007199254740992` answered `200` with that offset;
  - `9007199254740993.5` answered `200` with the rounded offset `9007199254740994`.
- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 74 files, 813 tests.
- Without `@Max` the four HTTP cases fail; without the mapper's bound its two cases fail.

## Remarks

- A decimal just above the bound, such as `9007199254740991.4`, still pages from the bound itself. `Number()` rounds it before the checks, as it turns `0x10` into 16 and `1e3` into 1000. That holds for `limit` as well, and is #187.
- **Own review:** one reviewer for correctness, edge cases and security, one for tests and documentation, and each finding then checked by a separate refuter. Three findings were confirmed and fixed:
  - the documentation said that a larger value answers `400`, where it is a larger integer;
  - a test title and this note were inexact;
  - the mapper's own checks needed a database, and are now in the mapper's unit spec.

  The parsing of non-decimal numbers stays out of this change (#187).
