# Larger pages for triple reads

## Summary

`GET /triples` and `POST /triples/subjects/search` returned at most 100 items per page. A client reading a large coherent set therefore needed many consecutive pages. The trigger comes from WebArchi (iteration 8, measuring the opening of a view of 500 objects): reading that view took about twelve consecutive subject graph pages of about 0.2 s each.

A client may now ask for pages of at most `1000` items (`TRIPLE_MAX_LIMIT`). Without `limit` a page contains `50` items, as before (`TRIPLE_DEFAULT_LIMIT`). The change is backwards compatible:

- every request that was valid before returns the same response;
- only a `limit` between `101` and `1000`, which used to return `400`, is now executed;
- a `limit` above `1000` returns `400`, as a `limit` above `100` used to.

## Changes included

- `src/infrastructure/onedb-triples/triple.types.ts`: `TRIPLE_MAX_LIMIT = 1000`, next to `TRIPLE_DEFAULT_LIMIT = 50`.
- `src/api/triples/triples.contracts.ts`: `TripleQueryDto` and `SubjectGraphSearchDto` validate `limit` against `TRIPLE_MAX_LIMIT`. The OpenAPI description names `TRIPLE_DEFAULT_LIMIT` as the default and `TRIPLE_MAX_LIMIT` as the maximum.
- `src/api/triples/triples.request-mapper.ts`: `resolveLimit` uses the same limit and names it in the error message. `toSubjectGraphSearchInput` now also checks the limit with `resolveLimit`, as `toTripleFilterInput` already did.
  - In the production build the DTO already rejects a limit that is too large. That check depends on decorator metadata, and esbuild (tsx and Vitest) does not emit it. In the tests, `POST /triples/subjects/search` with `limit` `1001` therefore returned `200`.
  - Nothing changes for production as a result.
- `docs/api/api-layer.md`: the limit and the default of both routes; for `POST /triples/subjects/search`, `limit` counts subjects.
- Tests:
  - `tests/triples.request-mapper.spec.ts`:
    - without `limit` the mapper returns the default page;
    - the mapper accepts `101` and `1000`;
    - the mappers of both routes reject `0` and `1001`;
    - the DTOs of both routes validate the same limits.
  - `tests/triples-api.e2e-spec.ts`: with 120 subjects, both routes return 50 items and a `nextCursor` without `limit`. With `limit` `1000` they return all 120 without a `nextCursor`, and with `1001` they return `400`.

## Verification

- `npm run typecheck` and `npm run build`.
- `npx vitest run tests` against a temporary PostgreSQL 16 (`postgres:16-alpine`, removed afterwards): 28 test files, 208 tests passed.
  - In the first run, `tests/core-incremental-limit.e2e-spec.ts` hit its 5 s timeout once. That test does not touch pagination.
  - In the next run it passed in about 1 s.
- The three new tests fail with the limit of `main` `a896b3c` (`100`) and pass with this change.

## Remarks

- `GET /triples` reads the values of each triple separately, even with `includeMetadata=false`. A page of 1000 triples therefore costs proportionally more queries than a subject graph page, which reads the values in one go without metadata. The same bundled read for `GET /triples` with `includeMetadata=false` is a possible next step; it falls outside this change.
- The limit is fixed, not configurable. A client chooses a page between `1` and `1000` itself.
