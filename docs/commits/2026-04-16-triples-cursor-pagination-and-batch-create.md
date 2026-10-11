# Triples Cursor Pagination And Batch Create

## Summary

This change set further extends the generic OneDB triples API without changing the existing PostgreSQL storage model.

For collection reads, `GET /triples` now supports cursor-based pagination on ascending `Triples.id` besides `limit/offset`. The first page can be requested without a cursor and, when there are more results, returns a `nextCursor` for the follow-up request. The existing offset flow remains available, but `cursor` and `offset` may not be used together.

In addition, a generic batch endpoint has been added through `POST /triples/batch`. This endpoint supports two modes: `all-or-nothing`, in which the whole batch is processed in one transaction and fully rolled back on an error, and `best-effort`, in which each item is processed separately and successes and errors are reported per item. Deduplication continues to rely fully on the existing OneDB unique constraints and the reuse of `valueList` and `Triples` records.

## Changes included

- `src/api/triples/`
  - query contract extended with `cursor` and `nextCursor`
  - request mapper extended with explicit parsing and validation for cursor-based pagination
  - the mapper now rejects the combination `cursor + offset` deterministically
  - batch contracts added for `POST /triples/batch`
  - controller extended with the batch endpoint and response mapping for batch results
- `src/infrastructure/onedb-triples/`
  - filter types extended with cursor support
  - the repository query path now supports paging through `WHERE "id" > $cursor ORDER BY "id" ASC LIMIT ...`
  - the service returns collection data with an optional `nextCursor`
  - the service now supports transactional batch creation and best-effort batch processing
  - read-back of multiple created triples added for batch responses
- `src/validation/mutually-exclusive-fields.validator.ts`
  - reusable validator added for mutually exclusive fields
- `tests/`
  - mapper, repository, service and API tests extended for cursor pagination
  - regression tests added for stable paging over ascending `Triples.id`
  - batch tests added for:
    - `all-or-nothing` rollback on errors
    - `best-effort` error feedback per item
    - deduplication within a batch

## Schema objects in use

- `Triples`
- `valueList`
- `dataTypes`
- the existing `dt*` tables already used by the typed-value and triple layer, including:
  - `dtString`
  - `dtBoolean`
  - `dtInteger`
  - `dtDateTime`
  - `dtTime`
  - `dtBinary`

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm test`
- targeted suites for:
  - `tests/triples.request-mapper.spec.ts`
  - `tests/onedb-triples/triple.repository.spec.ts`
  - `tests/onedb-triples/triple.service.spec.ts`
  - `tests/triples-api.e2e-spec.ts`

## Remarks

- Persistent storage stays strictly within the existing OneDB schema; no new storage tables, migrations or batch-specific persistence structures were added.
- Cursor pagination is deliberately based on ascending `Triples.id` and not on a semantic ordering.
- Batch creation uses the same generic triple write paths as single `POST /triples` requests and respects the existing deduplication of `valueList` and `Triples` records.
- The expected error log from `health.e2e-spec.ts` in the negative health case remains visible in the test output, but is not a failing test.
