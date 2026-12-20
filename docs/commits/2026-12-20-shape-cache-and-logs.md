# The shape cache changes only after a commit, and the validation layer logs its fallbacks (#145)

## Summary

With incremental validation, `CoreValidationService` keeps the shapes that a full validation found, with a fingerprint of the stored shapes (their count and highest ID). A write's full validation kept the shapes of the dataset it left before anyone knew whether that dataset conformed or would be committed. A refused shape write so left shapes of a state that never existed in the cache, and evicted good ones. With one process that cost an extra full validation. With two, it could give a wrong verdict: after one instance refused to delete a subclass, another instance deleted a different one, which gave the stored shapes the same count and highest ID, and the first instance then validated with the shapes of the refused write and accepted a violation. A write's shapes are now kept only when it conforms, once its transaction has committed.

The owner decided that several HD processes may serve one database, as long as only HD writes the triples. The decision index and the documents record it.

The validation layer logged nothing about incremental validation, and little about its worker. It now logs each fallback to a full validation, each restart and end of the worker and each timeout, and `GET /validation/capabilities` reports whether the stored shapes let a write validate incrementally. The worker has one listener per event for as long as it lives.

## Changes included

- `src/validation/shacl/core-validation.service.ts`:
  - `underValidationLock` runs every transaction under the validation lock: writes, dry runs, audits and the legacy validations. For each transaction it holds a slot, keyed by its executor; `assertWritten` puts the shapes of a write that conforms there (`keepOnCommit`), and they become the kept shapes once the transaction has committed. An audit and a dry run write nothing, so the shapes they read are those stored, and are kept at once, as before. A write outside such a transaction keeps none. The full validations return their verdict with the shapes they found (`Verdict`, `foundShapes`) instead of keeping them themselves.
  - `fullValidationReason` names why a change validates in full. `logFallback` logs "SHACL validation of a write falls back to a full validation: <reason>" (or "of a dry run") at `log` when the reason differs from that of the fallback before it, and at `debug` otherwise: shapes that make every write validate in full give one line at the default `LOG_LEVEL`, not one per write, and the default mode, with incremental validation off, has no fallback and logs none.
  - The worker gets one listener for each of `message`, `error` and `close` when it starts, for as long as it lives. They hand the event to the validation it runs (`WorkerRun`), or forget a worker that ends between validations, as before. A validation no longer adds and removes listeners of its own. `onModuleDestroy` waits for the worker's end through the promise its `close` settles.
  - New lines: "SHACL validation exceeded its time limit of <n> ms; its worker was stopped" (`warn`), "SHACL validation worker ran out of its heap of <n> MiB" (`warn`), "SHACL validation worker restarted (pid <n>); the previous one ended: <why>" (`log`), "SHACL validation worker started (pid <n>)" (`debug`). Every end of the worker is now logged once as a warning: the other ends already were.
  - `storedShapes()` says whether the stored shapes, as this process last read them, let a write validate incrementally: `incremental`, `full` with the `ReadModel.reason`, or `unknown` when the process has not read them since it started or since their fingerprint changed. With incremental validation off it answers `full`.
- `src/api/validation/validation.controller.ts`: `GET /validation/capabilities` adds `storedShapes` (`validation` and `reason`) to its response. The route has no response schema yet (#130), which can take over the two fields; only the prose of the OpenAPI document changes.
- `src/infrastructure/onedb-triples/triple.service.ts`: the three write transactions take the validation lock through `CoreValidationService.underValidationLock` instead of `DatabaseService.exclusiveTransaction`. Most of the diff is the indentation of `mutateTriples`.
- `scripts/check-mutations.mts`: the lock mutations of the writes and of the audit, the three fallback mutations and one scope mutation follow the new text. Two new mutations keep the shapes of a write before its verdict and its commit, as before this change, and those of a valid write before its commit.
- Tests:
  - `tests/validation/shape-cache.spec.ts` (new): a refused shape write, and a valid one whose transaction fails after its validation, leave the kept shapes as they were, and the next write validates incrementally by them; the states of `storedShapes()`.
  - `tests/validation/validation-logging.spec.ts` (new): the line of a fallback, once per reason and a repeat at `debug`, none for an incremental write or in the default mode; the start of the worker and its restart with why the previous one ended.
  - `tests/validation/worker-lifecycle.spec.ts` (new): one listener per event during and between validations; an application that closes while validations wait in the queue answers them with the retryable `503` and leaves no validation process behind.
  - `tests/incremental-orchestration.e2e-spec.ts`: two tests with two instances, the fingerprint of a refused write that the other instance commits, and `storedShapes` per instance.
  - `tests/validation/worker-recovery.spec.ts` expects the timeout's line where it expected no warning; `tests/validation/literal-nodes.spec.ts` learns the shapes through a dry run, since a write outside a transaction of the service keeps none; the mock of `tests/auth/shape-scope.spec.ts` has `underValidationLock`.
- Documents: AGENTS.md (a rule for the kept shapes, the lock, the worker's listeners and lines), `docs/architecture/incremental-validation.md` (the fingerprint's premise, what is kept when, the log, a section on several processes, the evidence), `docs/api/api-layer.md` and the README (`storedShapes`, the worker's lines, several processes in a deployment), and a row in the decision index.

## Verification

- Each new test fails on `main`'s services, for the reason it names, except the shutdown test: `main` already refused a validation that comes after `onModuleDestroy` (#216). It fails when that refusal is removed.
- The two-instance test accepts the violation (`201` instead of `400`) when the shapes of a write are kept before its verdict and its commit, as on `main`.
- The incremental-equivalence tests and the e2e tests of two instances pass unchanged in what they assert.
- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents` and the full `npm test` pass (115 files, 1,976 tests); `npm run check:mutations` rejects all 16 mutations, the two new ones included.

## Remarks

- A `reason` of `storedShapes` is a text for people; its wording may change. `GET /validation/capabilities` reads the fingerprint of the stored shapes when incremental validation is on, so the route then needs the database.
- The line of a fallback is deduplicated against the fallback before it only: a fallback whose reason recurs after others gives a new line at `log`.
- The shutdown of a running validation is still logged as an engine failure of a worker stopped by `SIGKILL`, as on `main`: a request still waited for it.
