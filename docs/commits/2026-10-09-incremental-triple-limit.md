# Triple limit in incremental validation

## Summary

A full validation rejects a dataset above `SHACL_MAX_DATA_TRIPLES` when it reads the dataset (`ValidationResourceLimit`, 503). An incremental validation (`SHACL_INCREMENTAL_VALIDATION=true`, pull request #23) does not read the dataset, so the limit no longer applied to writes. An incremental validation now counts the stored triples (`SELECT count(*)`). A dry run counts the dataset the change would produce. Above the limit the same 503 follows as with a full validation.

## Changes included

- `src/validation/shacl/core-dataset.ts`: `count(executor)`.
- `src/validation/shacl/core-validation.service.ts`: the count in the incremental path.
- `docs/architecture/incremental-validation.md`: the limit.
- `tests/core-incremental-limit.e2e-spec.ts` (new): with a limit of 12 triples, a batch and a dry run that would exceed it are rejected with `ValidationResourceLimit`. A write up to the limit succeeds.

## Verification

- `npm run typecheck` and `npm run build`.
- `npx vitest run tests` against a temporary PostgreSQL 16: 28 test files, 205 tests passed.
- The new test fails without this change.

## Remarks

- Found on the WebArchi side of the incremental validation, shortly after the merge of #23. Without the setting nothing changes.
