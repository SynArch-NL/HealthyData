# A best-effort batch reports what committed, and stops when its client is gone

## Summary

Issues [#272](https://github.com/SynArch-NL/HealthyData/issues/272) and [#252](https://github.com/SynArch-NL/HealthyData/issues/252), both about the best-effort `POST /triples/batch`, which writes and validates each item in a transaction of its own under the validation lock.

- **#272.** With `includeItems`, an item reads its triple back after its commit. When that read failed, for example with `503` `DatabaseUnavailable`, the item was counted in `succeeded` and listed in `items` as a failure with that `503`, so the response contradicted itself and a client could retry an item that was stored. Such an item is now a success without `triple`: `{"index":0,"success":true}`. Of the two choices the issue left open, this is the simpler one: an item that committed is a success, and the triple that could not be read is left out.
- **#252.** A best-effort batch went on until its last item after its client had closed the connection, holding every other validated write back meanwhile. It now stops before its next item: the item that runs completes, as each item is all or nothing, and the items after it are neither validated nor written. Its audit line says how many items it left (`notProcessed`).

## Changes included

- `src/infrastructure/onedb-triples/triple.service.ts`: the best-effort batch reads an item's triple back outside the `try` of its write (`readCommittedItem`), so a failed read leaves the item a success without `triple`; an unexpected error of HD in that read is logged as that of a failed item is. Before each item it asks whether the request's connection has closed, and stops when it has, recording the items it left (`markNotProcessed`). `failed` counts the items it processed and that did not commit, which is `total - succeeded` unless the batch stopped.
- `src/infrastructure/onedb-triples/triple.types.ts`: the `triple` of a success item is optional, and the batch request carries `requestClosed`.
- `src/api/triples/triples.controller.ts`: the batch route passes `requestClosed`, which asks whether the request's socket is destroyed. The request's own stream does not tell: Node closes it once the body has been read. The operation's description names the stop.
- `src/api/triples/triples.contracts.ts`: an item without a triple is answered without one, and the OpenAPI description of `triple` says when it is absent. In the OpenAPI document the property becomes an `allOf` of its reference with that description.
- `src/common/request-context.ts`: `markNotProcessed` and `notProcessed`, beside `markCommitted`, keyed by the request's client.
- `src/auth/audit.interceptor.ts`: a request line has `notProcessed` when its batch stopped.
- `docs/api/api-layer.md`: "Batch Behavior" describes both changes; "Audit" describes `notProcessed`, with `batchSize` as `inserted` plus `failed` plus `notProcessed`.
- Tests:
  - `tests/triples-api.e2e-spec.ts`: a best-effort batch of two items whose first read-back fails with `503` `DatabaseUnavailable` answers `succeeded: 2`, `failed: 0`, the first item a success without `triple` and the second with it, and both triples are stored.
  - `tests/auth.e2e-spec.ts`: over a real connection, a best-effort batch of three items whose first item waits inside its transaction until the client has closed the connection and HD has seen it close. Only the first item is stored, and the audit line has `status: 201`, `committed: true`, `batchSize: 3`, `inserted: 1`, `failed: 0` and `notProcessed: 2`.

## Verification

- Both tests fail on `main` (`941b4ea`): the first item of the #272 test is a failure with the `503`, and the #252 test stores all three items.
- On copies, restored afterwards: without `notProcessed` in the audit line, the #252 test fails on the line; with `requestClosed` asking the request's stream (`request.raw.destroyed`) instead of its socket, the batch stops before its first item, and the test never sees the item run.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` passes 2,056 tests in 119 files, and `npm run check:mutations` rejects 16 of 16 mutations.
- The own review (two reviewers, correctness and edge cases; tests, documents and security; then a check of each finding) found no P0 or P1. Fixed:
  - P2: a description on the `$ref` property `triple` turned its schema into an `allOf`, a change of the document's structure for a client that generates its types from it; the text is on `success` now, and `triple` stays a bare `$ref`.
  - P3: a read-back that failed with one of HD's own errors left no trace; HD now logs a warning that names the item, its triple and the status, which the #272 test checks, and `api-layer.md` no longer says that a read of the subject always returns the triple.
  - P3: the #252 test releases the item that waits in a `finally`, so that a failure of the test does not hang the tests after it.
  - P3: `api-layer.md` says that a client whose batch stopped finds the items that succeeded before the stop stored, and that sending it again stores each triple once.
- Stays, P3: the check of `socket.destroyed` can run one more item in the short window between the client's close and the end of the socket, and an item that already waits for the lock runs; the item that runs is documented as such. A stop before the first item has no test of its own: its check is the same line, before `processed` counts the item.

## Remarks

- **The response of a stopped batch** is sent to no one. Its counts are those of the items processed, so its audit line adds up: `batchSize` is `inserted` plus `failed` plus `notProcessed`.
- **What HD sees** is the connection of its peer. A proxy in between stops the batch only when it closes its own connection to HD as its client goes; `api-layer.md` says so.
- **Not included**, as the issues say: cancelling the item that runs (#252), and the all-or-nothing batch and `POST /triples`, whose `503` after a commit #130 documented (#272).
