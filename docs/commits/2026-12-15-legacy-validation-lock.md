# A validation waits for the validator's queue at most a documented time

## Summary

Issue [#165](https://github.com/SynArch-NL/HealthyData/issues/165). `CoreValidationService` runs one validation at a time in its worker, and a validation's time limit starts when the worker begins it. Writes, dry runs and audits take the validation lock, so they never queued behind one another in a process. The legacy subject routes (`POST /validation/subjects/:subjectValueListId` and `.../resolved`) read the whole store and validated it without the lock, each for up to `SHACL_AUDIT_TIMEOUT_MS`, so a write behind them waited in the queue without a limit, holding the validation lock and a pooled connection.

The issue left two ways open: a limit on the wait in the queue, or the legacy routes under the validation lock. This change takes the second. The routes then behave as the audit `POST /validation/dataset`, which holds the lock for its whole validation, so writes wait for them at most `DB_LOCK_TIMEOUT_MS` and answer `503` `LockTimeout` with `retryable: true`, and the routes wait for a write within the same limit. It needs no new limit, and every validation in a process holds the lock, so none waits in the queue behind another.

## Changes included

- `src/validation/shacl/core-validation.service.ts`: `underValidationLock`, the audit's `exclusiveTransaction` on the validation lock, which `audit()` now uses as well.
- `src/validation/shacl/subject-shape-validation.service.ts`: `validateSubjectAgainstShape` and `validateSubjectAgainstResolvedShapes` read the subject graph and validate under the lock. An unknown subject answers `404` before the lock is waited for; the graph is read again under it. A caller must not hold the lock already.
- `tests/legacy-validation-lock.e2e-spec.ts`: while either legacy route validates (a spy holds its validation), a write answers `503` `LockTimeout`, `retryable: true`, after `DB_LOCK_TIMEOUT_MS`, and afterwards the route answers `200` and a write `201`. Either route waits for another holder of the lock as long, and answers `200` once it is free. An unknown subject answers `404` at once while the lock is held.
- `src/infrastructure/db/database.service.ts`: the comment on the limit on a session idle in a transaction no longer says that a validation can wait behind others in the worker.
- `AGENTS.md`, "SHACL validation", and the decision row on the validation lock in `docs/architecture/README.md`: the legacy routes take the lock, and every validation does.
- `README.md`: "Legacy JSON shape adapters" and "Limits on waiting", where the item "Not bounded yet" is removed; `docs/api/api-layer.md`, "Validation API".

## Verification

- With the legacy service of `main` put back, the tests of the lock fail; without the read before the lock, the `404` test fails; with the change all pass.
- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite.

## Remarks

- Own review (correctness and edge cases, security, tests and documentation, then a separate refutation): no P0 to P2. Fixed: the `404` of an unknown subject waited for the lock; the README paragraph split the list of routes; `release()` in the tests ran only after the assertions; the test of a route waiting for the lock covered one route and had no lower bound; a branch for a caller's own executor skipped the lock (removed); and the stale comment, `AGENTS.md` and the decision row. Refuted: that the legacy routes answering `503` `LockTimeout` is undocumented. Two findings predate this change and stay: `validation:audit` routes are in the audit log only with `AUDIT_LOG_READS=true`, so who held the lock is not in the default log; and a `validation:audit` client can hold the lock for up to `SHACL_AUDIT_TIMEOUT_MS` per audit, as it already could with `POST /validation/dataset`, where rate limiting per client is out of scope.

- The legacy routes now also wait for writes, and serialize with the writes of every instance, as the audit does. They read a state that no write changes while they validate.
- The limit on a session idle in a transaction stays `SHACL_AUDIT_TIMEOUT_MS` plus `SHACL_MUTATION_TIMEOUT_MS` plus five seconds; a legacy route is one audit and keeps within it.
