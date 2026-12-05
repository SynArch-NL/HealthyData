# Reads and /health answer while writers wait, and every wait has a limit

## Summary

Issue [#120](https://github.com/SynArch-NL/HealthyData/issues/120). A write took a pooled connection and then waited for the validation lock without a limit, so `DB_POOL_MAX` waiting writers held up every read and `GET /health`; nothing bounded the wait for a connection, a statement, or the time a client takes to send its request.

Writes, dry runs and audits now go through `DatabaseService.exclusiveTransaction`: they wait for the validation lock in a queue in the process, first come first served and without a pooled connection, so only one of them per process waits in PostgreSQL. The wait, in the process and in PostgreSQL together, lasts at most `DB_LOCK_TIMEOUT_MS` and then answers `503` `LockTimeout`, `retryable: true`. A pooled connection that is not free within `DB_POOL_ACQUIRE_TIMEOUT_MS`, and a PostgreSQL that cannot be reached, answer `503` `DatabaseUnavailable` instead of `500`. PostgreSQL cancels a statement after `DB_STATEMENT_TIMEOUT_MS` (`statement_timeout`), also when its caller has gone, which answers `503` `StatementTimeout`. Fastify gets `HTTP_REQUEST_TIMEOUT_MS` as its limit on receiving a request. `GET /health` checks the database over a pool of one connection of its own. HD's connections use TCP keepalive. An audit keeps holding the validation lock for its whole validation; the choice is recorded.

## Changes included

- `src/infrastructure/db/exclusive-queue.ts` (new): a first-in, first-out queue whose waiters give up after a time limit.
- `src/infrastructure/db/database.service.ts`: `exclusiveTransaction` (the queue, `lock_timeout` set to the rest of the limit for the lock statement and reset to the database's own setting after it, a statement timeout during the lock wait answered as `LockTimeout`); a pool that has no connection free in time logged as a warning without a stack; `connectionTimeoutMillis`, `statement_timeout` and keepalive on the pools; a health pool of one connection per pool generation, ended with it; `query()` checks a client out itself, as `pool.query` did, so that a failed acquisition answers `503`; SQLSTATEs `57014` and `55P03` answer `503` and are logged as warnings without the statement; a `55P03` outside the validation lock says "Timed out waiting for a database lock".
- `src/infrastructure/onedb-triples/triple.service.ts`, `src/validation/shacl/core-validation.service.ts`: the three write paths and the audit take the validation lock through `exclusiveTransaction`.
- `src/validation/env.schema.ts`, `.env.example`: `DB_POOL_ACQUIRE_TIMEOUT_MS` (default 10 s), `DB_LOCK_TIMEOUT_MS` (60 s), `DB_STATEMENT_TIMEOUT_MS` (60 s), `HTTP_REQUEST_TIMEOUT_MS` (60 s), each from 1 ms to a day.
- `src/http-adapter.ts`: `requestTimeout`, and a `headersTimeout` no longer than it, because Node bounds a whole request by the larger of the two.
- Tests:
  - `tests/db/exclusive-queue.spec.ts`: order, giving up, a release called twice.
  - `tests/db/bounded-waits.e2e-spec.ts`:
    - a cancelled statement outside and inside a transaction;
    - a busy pool while `ping` still answers;
    - a refused and a silent server;
    - writers that wait with one connection in PostgreSQL and time out together;
    - a writer behind a holder of the same process;
    - the time in the process counted against the same limit;
    - a statement timeout during the lock wait;
    - `lock_timeout` back to normal after the lock, and another lock's `LockTimeout`;
    - the queue after a failed transaction;
    - a query whose backend is terminated or whose connection is reset.

    The holders signal when they have the lock instead of a fixed sleep.
  - `tests/bounded-waits.e2e-spec.ts`: the steps of the issue through HTTP, and an audit that waits within the same limit.
  - `tests/limits-config.spec.ts`: defaults, bounds, and a slow body answered with `408` within a limit below 60 seconds. The doubles of `DatabaseService` in `tests/onedb-triples/triple.service.spec.ts` and `tests/auth/shape-scope.spec.ts` offer `exclusiveTransaction`; the latter still records the lock statement the service names.
- README ("Limits on waiting", new, and the references to it), `docs/api/api-layer.md` (the write flow, the audit, the `408` and `503` rows), `AGENTS.md` (the lock rule and "Layers"), and a row in `docs/architecture/README.md` for the queue, the limits and the audit's choice.

## Verification

- `npm run typecheck` passes; the full suite passes against a disposable PostgreSQL 16.
- The steps of the issue, through HTTP with `DB_POOL_MAX=3`: with the lock held by another session and five writers waiting, `GET /health` and `GET /triples` answer `200` within a second, and each writer answers `503` `LockTimeout` with `retryable: true` within the limit.
- Own review: three reviewers (correctness and concurrency; security and availability; tests and documentation), then a reviewer who tried to refute every finding. These stood and are fixed:
  - **`HTTP_REQUEST_TIMEOUT_MS` below 60 seconds did not bound the body,** because Node's `headersTimeout` stayed at 60 s.
  - **`lock_timeout` stayed set for the rest of the write,** and every `55P03` named the validation lock.
  - **The tests did not prove** that the time in the process counts against the limit, that a writer behind a holder of the same process stops within the limit, or that the audit waits through the queue; nor the new checkout of `query()`, keepalive or the reset of `lock_timeout`. Each of those mutants now fails a test.
  - **Fixed sleeps** before the writers started.
  - **A busy pool logged an error with a stack** for every waiting request.
  - **The README claimed every wait had a limit,** gave the SHACL row the new bounds, left out the pool acquisition after the lock wait, and understated the connections during a certificate renewal.
  - **The `408` row** stood after `409`.
  - **A dead stub** in `tests/db/database-error-log.spec.ts`.

  Refuted or out of scope:
  - a cap on the queue and fairness between clients (not a regression; #151);
  - a connection reserved for the lock holder (an enhancement);
  - the `includeGraph` route in "Not bounded yet" (covered by "the legacy subject routes", and removed by #125);
  - the per-item wait and the lost `code` of a best-effort batch (#151, #129).

  A statement whose reply never comes is not bounded on HD's side: [#169](https://github.com/SynArch-NL/HealthyData/issues/169).
- Codex's review asked to map a `COMMIT` past `statement_timeout` to `StatementTimeout`, with a commit of unknown outcome. Refuted: PostgreSQL turns `statement_timeout` off for the work of `COMMIT` (deferred triggers, the wait for synchronous replication). `tests/db/bounded-waits.e2e-spec.ts` shows a deferred trigger of two seconds that commits past a limit of 300 ms, and the README says so.

- In CI the reset test left a backend running `pg_sleep` after its connection was reset, which made the btree test of `tests/onedb-values.e2e-spec.ts` fail (the snapshot issue of #136). The test now ends that backend before the next file runs.

## Remarks

- The default values are proposals; the owner confirms them in the pull request.
- An audit keeps the lock rather than reading a snapshot: the validator runs one validation at a time, so writes would wait behind an audit there anyway, and without a limit.
- The wait of a validation in the validator's own queue is not bounded yet; writes can wait there behind the legacy subject routes, which validate without the lock ([#165](https://github.com/SynArch-NL/HealthyData/issues/165)).
- `HTTP_REQUEST_TIMEOUT_MS` is checked by Node every 30 seconds, so a `408` can come up to 30 seconds after the limit.
