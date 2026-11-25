# A test fails when a write path loses the validation lock

## Summary

Issue [#133](https://github.com/SynArch-NL/HealthyData/issues/133). Every write route takes the validation lock (`validationLock`, through `DatabaseService.exclusiveTransaction`), so that two writes which conform alone and violate a shape together cannot both commit. No test guarded that. The only concurrency test sent two all-or-nothing batches, which also wait for each other's row locks, and `tests/auth/shape-scope.spec.ts` compared the statements of all routes as one set, so a route without the lock was hidden by the others.

`tests/validation-lock.e2e-spec.ts` now sends such writes at the same time to two instances of HD that share the database, in both validation modes, and expects one side to commit and the stored dataset to conform. The two instances exclude each other only through the lock in PostgreSQL, so the test also covers the lock statement itself, and not just the queue of one instance.

Without the lock, two writes overlap only between their insert and their validation, which is a short window. The test therefore wraps `CoreValidationService.assertWritten` and holds each write there until a second write arrives, or for 150 ms. Under the lock no second write can arrive, so a meeting means that two writes were in that window at the same time. Without the lock the two are released together, each reads before the other commits, and both conform. The test counts the meetings and expects none.

## Changes included

- `tests/validation-lock.e2e-spec.ts` (new), run once per validation mode:
  - One case per write route (POST /triples, all-or-nothing batch, best-effort batch, transaction). Each sends eight values for a property under `sh:maxCount 1`, alternately through the route under test and through POST /triples, spread over the two instances. A transaction commits with the hash of a dry run made before the race.
  - A second case for the all-or-nothing batch. A batch upserts the `valueList` rows of all its terms, existing ones included, so it holds row locks on the shared subject and predicate, and every write in the first case waits for those. A batch without the validation lock therefore still passed the first case. In the second case, batches link to a node under `sh:class` while transactions delete that node's type, a deletion that shares no row with a batch. Either the links or the deletion may commit, not both.
  - Every refusal must be the one its case expects; any other answer fails the test. In the `sh:maxCount` case that is a validation failure with the constraint's code, and for a transaction only a stale hash (`409`): its dry run was made before the race, so once a value has committed its hash is stale, and under the lock it cannot reach validation. In the `sh:class` case a transaction may also fail validation, or find the type already deleted. A best-effort item reports only the status and message of its error, so for it the code is not checked.
  - Each instance audits the store after the test's triples are stored, which makes it read the shapes again: the tables restart their IDs for each test, and the shape fingerprint of incremental validation is the count and the highest ID of the shape triples, so an instance that did not write a test's shape could take the shapes of the test before for it.
  - Each case may take 20 seconds: with the lock each write is held for the full 150 ms.
- `tests/auth/shape-scope.spec.ts`: the `shapes:write` refusal is checked per route, with the lock as the only statement before it. Its double of `DatabaseService` has a `transaction` without the lock, so a route that used it fails on the order of the statements, not on a missing method. A new case covers the best-effort batch, whose refusal of the whole batch comes before any transaction and whose items are each checked again under the lock.
- `AGENTS.md`, "Rules": the lock row names these tests and what they check, instead of "Review only".

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 71 files, 753 tests, with `main` merged in.
- `tests/validation-lock.e2e-spec.ts` passed in five runs in a row with the lock in place.
- Each mutation below was applied alone, and both test files were run against it. "Both modes" means the case failed with incremental validation off and on.

| Mutation | Failing tests |
| --- | --- |
| `createValidatedTriple` (single triple and best-effort item) uses `transaction` instead of `exclusiveTransaction` | the `sh:maxCount` case of every route, both modes; the POST /triples and best-effort cases of `shape-scope.spec.ts` |
| The all-or-nothing batch uses `transaction` | the `sh:class` case, both modes; the all-or-nothing case of `shape-scope.spec.ts` |
| `mutateTriples` (transaction) uses `transaction` | the transaction case and the `sh:class` case, both modes; three cases of `shape-scope.spec.ts` |
| Only the best-effort item uses `transaction` | the best-effort case, both modes; the best-effort case of `shape-scope.spec.ts` |
| Only POST /triples uses `transaction` | the `sh:maxCount` case of every route, both modes (each one also sends through POST /triples); the POST /triples case of `shape-scope.spec.ts` |
| `mutateTriples` reads the dataset and the deleted triples before it takes the lock | the transaction case with incremental validation off (a stale dry run then fails validation instead of answering `409`) |
| `exclusiveTransaction` skips the lock statement and keeps its in-process queue | all ten cases of `validation-lock.e2e-spec.ts` |

## Remarks

- The shape fingerprint relies on IDs that are never reused. Only an emptied store that restarts its IDs, as the test bootstrap does, can give two shape sets the same fingerprint; the tests audit on every instance for that reason.
- Own review: one reviewer for the correctness of the tests as guards, one for test quality and documentation, each finding then checked by a separate refuter. Four findings were confirmed and fixed:
  - a transaction's reads moved before the lock passed both files, because a stale dry run that failed validation counted as refused: a transaction in the `sh:maxCount` case must now answer `409`, and the AGENTS.md row says what the tests check;
  - three of the `shape-scope.spec.ts` cases counted in the mutation table failed only because the double had no `transaction`: it has one now, and the table counts again;
  - this note said a best-effort refusal was checked for the constraint's code;
  - the fingerprint workaround protected only one case: every instance now audits after the triples are stored.

  A fifth finding, that a timeout would leave writes running into the next test, was largely refuted: under the lock only one write is held at a time, and a timeout is itself a failure. The cases have a 20-second timeout all the same.
