# Triple Batch Performance

## Summary

This change speeds up the generic `POST /triples/batch` write route without adding domain-specific endpoints, storage or terminology. Clients can optionally skip successful triple projections when they only need the transaction outcome.

## Changes included

- `src/api/triples/` and `docs/api/api-layer.md`
  - optional, backwards-compatible `includeItems` response projection for batch writes documented and offered through OpenAPI
  - the default behavior keeps returning successful expanded triples
  - with `includeItems: false`, counts and best-effort error items remain available
- `src/infrastructure/onedb-triples/` and `src/validation/shacl/`
  - batch-local value reuse reduces repeated storage lookups
  - new subjects are determined before the triple write, so the final batch graph can be validated generically right away
  - compact responses skip the expensive successful read-back in both batch modes
- `scripts/triple-batch-performance.ts`
  - reproducible generic smoke test for 50 and 500 triples, with five warm runs and p95 limits
- `tests/`
  - regression coverage for default and compact responses, value reuse, subject status, storage preservation and request mapping
- `.gitignore`
  - temporary local log and JSON artifacts are no longer offered as changes

## Verification

Passed:

- `npm run typecheck`
- `npm run build`
- `npm run test` - 126 tests
- `HEALTHYDATA_API_BASE_URL=http://127.0.0.1:3001 npm run smoke:triple-batch-performance`
  - 50 triples: p95 165.5 ms, limit 1,000 ms
  - 500 triples: p95 1,276.5 ms, limit 5,000 ms

## Remarks

- No new tables, views, cache layers or Scheduler-specific contracts were added.
- Atomic batch semantics, SHACL validation and the default response for existing clients are preserved.
