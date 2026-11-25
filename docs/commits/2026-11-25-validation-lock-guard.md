# A test fails when a write path loses the validation lock

## Summary

Issue [#133](https://github.com/SynArch-NL/HealthyData/issues/133). Every write route takes the validation lock (`validationLock`, through `DatabaseService.exclusiveTransaction`), so that two writes which conform alone and violate a shape together cannot both commit. No test guarded that. The only concurrency test sent two all-or-nothing batches, which also wait for each other's row locks, and `tests/auth/shape-scope.spec.ts` compared the statements of all routes as one set, so a route without the lock was hidden by the others.

`tests/validation-lock.e2e-spec.ts` now sends such writes at the same time to two instances of HD that share the database, in both validation modes, and expects one side to commit and the stored dataset to conform. The two instances exclude each other only through the lock in PostgreSQL, so the test also covers the lock statement itself, and not just the queue of one instance.

Without the lock, two writes overlap only between their insert and their validation, which is a short window. The test therefore wraps `CoreValidationService.assertWritten` and holds each write there until a second write arrives, or for 150 ms. Under the lock no second write can arrive, so a meeting means that two writes were in that window at the same time. Without the lock the two are released together, each reads before the other commits, and both conform. The test counts the meetings and expects none.

## Changes included

- `tests/validation-lock.e2e-spec.ts` (new), run once per validation mode:
  - One case per write route (POST /triples, all-or-nothing batch, best-effort batch, transaction). Each sends eight values for a property under `sh:maxCount 1`, alternately through the route under test and through POST /triples, spread over the two instances. A transaction commits with the hash of a dry run made before the race.
  - A second case for the all-or-nothing batch. A batch upserts the `valueList` rows of all its terms, existing ones included, so it holds row locks on the shared subject and predicate, and every write in the first case waits for those. A batch without the validation lock therefore still passed the first case. In the second case, batches link to a node under `sh:class` while transactions delete that node's type, a deletion that shares no row with a batch. Either the links or the deletion may commit, not both.
  - Every refusal must be the expected one: a validation failure with the constraint's code, or, for a transaction, a stale hash or an already deleted triple. Any other answer fails the test.
- `tests/auth/shape-scope.spec.ts`: the `shapes:write` refusal is checked per route, with the lock as the only statement before it. A new case covers the best-effort batch, whose refusal of the whole batch comes before any transaction and whose items are each checked again under the lock.
- `AGENTS.md`, "Rules": the lock row names these tests instead of "Review only".

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 70 files, 746 tests.
- `tests/validation-lock.e2e-spec.ts` passed in five runs in a row with the lock in place.
- Each mutation below was applied alone, and both test files were run against it. "Both modes" means the case failed with incremental validation off and on.

| Mutation | Failing tests |
| --- | --- |
| `createValidatedTriple` (single triple and best-effort item) uses `transaction` instead of `exclusiveTransaction` | the `sh:maxCount` case of every route, both modes; five cases of `shape-scope.spec.ts` |
| The all-or-nothing batch uses `transaction` | the `sh:class` case, both modes; the all-or-nothing case of `shape-scope.spec.ts` |
| `mutateTriples` (transaction) uses `transaction` | the transaction case and the `sh:class` case, both modes; three cases of `shape-scope.spec.ts` |
| Only the best-effort item uses `transaction` | the best-effort case, both modes; the best-effort case of `shape-scope.spec.ts` |
| Only POST /triples uses `transaction` | the `sh:maxCount` case of every route, both modes (each one also sends through POST /triples); four cases of `shape-scope.spec.ts` |
| `exclusiveTransaction` skips the lock statement and keeps its in-process queue | all ten cases of `validation-lock.e2e-spec.ts` |

## Remarks

- The tables restart their IDs for each test, and the shape fingerprint of incremental validation is the count and the highest ID of the shape triples. An instance that did not write a test's shape can therefore take the shape of the test before for it when both have the same five IDs. The `sh:class` case stores its other triple first, so its shape gets different IDs. In a running store IDs are not reused, so this does not happen there.
- The own review of this pull request is still to come; its outcome will be recorded here.
