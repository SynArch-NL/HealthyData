# A best-effort batch reports what committed

## Summary

Issue [#272](https://github.com/SynArch-NL/HealthyData/issues/272), about the best-effort `POST /triples/batch`, which writes and validates each item in a transaction of its own under the validation lock.

With `includeItems`, an item reads its triple back after its commit. When that read failed, for example with `503` `DatabaseUnavailable`, the item was counted in `succeeded` and listed in `items` as a failure with that `503`, so the response contradicted itself and a client could retry an item that was stored. Such an item is now a success without `triple`: `{"index":0,"success":true}`. Of the two choices the issue left open, this is the simpler one: an item that committed is a success, and the triple that could not be read is left out.

## Changes included

- `src/infrastructure/onedb-triples/triple.service.ts`: the best-effort batch reads an item's triple back outside the `try` of its write (`readCommittedItem`), so a failed read leaves the item a success without `triple`; an unexpected error of HD in that read is logged as that of a failed item is.
- `src/infrastructure/onedb-triples/triple.types.ts`: the `triple` of a success item is optional.
- `src/api/triples/triples.contracts.ts`: an item without a triple is answered without one, and the OpenAPI description of `triple` says when it is absent. In the OpenAPI document the property becomes an `allOf` of its reference with that description.
- `docs/api/api-layer.md`: "Batch Behavior" describes the item.
- Tests: `tests/triples-api.e2e-spec.ts`: a best-effort batch of two items whose first read-back fails with `503` `DatabaseUnavailable` answers `succeeded: 2`, `failed: 0`, the first item a success without `triple` and the second with it, and both triples are stored.

## Verification

- The test fails on `main` (`941b4ea`): its first item is a failure with the `503`.
- The independent review follows on the pull request.

## Remarks

- **Not included**, as the issue says: the all-or-nothing batch and `POST /triples`, whose `503` after a commit #130 documented.
