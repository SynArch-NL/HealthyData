# Larger pages for triple reads: review points

## Summary

Processing of the Claude review of pull request #25 (larger pages for triple reads). Four of the five findings have been fixed; the fifth stays open for a reason.

## Findings and fixes

1. **`limit: null` on `POST /triples/subjects/search` returned 500.** Fixed.
   - The problem: class-transformer leaves `null` in place and `@IsOptional` then skips validation. `resolveLimit` treated only `undefined` as missing, so `parseQueryInteger` failed on `null.trim()`. Before this change, `dto.limit ?? TRIPLE_DEFAULT_LIMIT` returned the default page.
   - The fix: `resolveLimit` treats `null` as missing and returns the default page of 50, as before.
2. **A limit that is neither a number nor text returned 500** where the DTO does not run (tsx, Vitest). Fixed: `parseQueryInteger` rejects any other value with `400 limit must be an integer`.
3. **A page of 1000 triples on `GET /triples` cost thousands of queries at once.** Fixed.
   - Without metadata, `GET /triples` now reads the values of a page in one go (`expandTriplesWithoutMetadata`), as the subject graph search already did. The response stays the same: `readValues` returns the same values and the same errors as `readValue`.
   - With metadata, `TripleService` expands a page in chunks of 100 triples (`METADATA_EXPANSION_CHUNK`). This way a large page never queues more queries at once in the pool than a page of the old maximum.
4. **The subject graph search with `includeMetadata: true`** expanded all triples of a page at once. Fixed with the same chunks of 100 triples.
5. **The limit check in the mapper repeats the DTO.** Not fixed in this change.
   - The cause runs deeper: under esbuild (Vitest, tsx) decorator metadata is missing, so the `ValidationPipe` validates no body or query DTO at all.
   - A structural fix, for example a Vitest transform that emits decorator metadata, touches all routes and tests and falls outside this change.
   - The check in the mapper keeps the limit guarded and testable even without that metadata.
   - The DTO rules for `limit` are now tested separately with `class-validator`.

## Changes included

- `src/api/triples/triples.request-mapper.ts`: `resolveLimit` and `parseQueryInteger` accept an unknown value. `null` returns the default page; a value that is neither a number nor text returns `400`.
- `src/infrastructure/onedb-triples/triple.service.ts`: `expandTriplesWithMetadata` (in chunks of `METADATA_EXPANSION_CHUNK` = 100 triples), used by `findExpandedTriples` and `findExpandedSubjectGraphs`. Without metadata, `findExpandedTriples` uses `expandTriplesWithoutMetadata`.
- Tests:
  - `tests/triples.request-mapper.spec.ts`:
    - `limit: null` returns the default page;
    - `'1000'` returns 1000;
    - `true`, `{}`, `[]`, `1.5`, `'1.5'` and `'many'` return `BadRequestException`.
  - `tests/onedb-triples/triple.service.spec.ts`:
    - the two tests without metadata now expect one bundled `readValues` with the values of the page, without the lookahead row, instead of one `readValue` per value; the expected responses are unchanged;
    - a new test expands 250 triples with metadata in order, with at most 300 pending value reads at once (3 per triple, 100 triples per chunk).
  - `tests/triples-api.e2e-spec.ts`: `POST /triples/subjects/search` with `limit: null` returns 50 subjects and a `nextCursor`.

## Verification

- `npm run typecheck` and `npm run build`.
- `npx vitest run tests` against a new temporary PostgreSQL 16 (`postgres:16-alpine`, removed afterwards): 28 test files, 210 tests passed.
- With fixes 1 and 3 reverted, the new tests fail:
  - the null test with `Cannot read properties of null (reading 'trim')`;
  - the chunk test with 750 instead of 300 pending reads.

## Remarks

- Outside this repository: WebArchi keeps a snapshot of the OpenAPI contract (`maximum: 100`). After the merge that snapshot will be regenerated there.
