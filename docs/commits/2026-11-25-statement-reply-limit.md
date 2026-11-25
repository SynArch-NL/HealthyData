# A statement whose reply never comes ends its connection within a limit

## Summary

Issue [#169](https://github.com/SynArch-NL/HealthyData/issues/169). Since #120 every wait of a request has a limit as long as PostgreSQL answers. A statement whose reply never came was still unbounded on HD's side. Two cases: a server or proxy that kept the connection open without answering, and a host that had gone while HD's data was unacknowledged. Such a statement waited until TCP gave up, minutes later. A write stuck that way held the validation lock's queue in the process, so every other write of the instance answered `503` `LockTimeout` meanwhile. A transaction that an HD process left behind when it went kept holding the validation lock for other instances until PostgreSQL noticed the connection was dead.

HD now waits at most `DB_STATEMENT_TIMEOUT_MS` plus five seconds for the reply to a statement. That includes `BEGIN`, the attribution, `COMMIT` and `ROLLBACK`. After that it ends the connection itself: pg fails the statement and emits `'error'`, the transaction answers `503` `Database connection lost` along its existing path, and the pool drops the client. A read through `query()` whose connection ends now answers the same `503`, instead of `500` `Database query failed`. PostgreSQL also ends a session of HD that stays idle in a transaction for longer than the longest validation (`idle_in_transaction_session_timeout`). That releases the lock of a transaction an HD process left behind.

## Changes included

- `src/infrastructure/db/database.service.ts`:
  - `withReplyLimit` runs one statement with a timer. When the timer expires, it logs a warning and ends the connection at once (`endConnection` destroys the socket; `client.end()` would wait for a peer that may never answer). `executeQuery`, `BEGIN`, the attribution, `COMMIT` and `ROLLBACK` run through it.
  - The limit is `DB_STATEMENT_TIMEOUT_MS` plus `REPLY_GRACE_MS` (5,000 ms). It lies above `statement_timeout`, so a statement that PostgreSQL cancels is still answered by PostgreSQL (`503` `StatementTimeout`, connection kept).
  - The pools set `idle_in_transaction_session_timeout` to `SHACL_AUDIT_TIMEOUT_MS` + `SHACL_MUTATION_TIMEOUT_MS` + 5,000 ms (335 seconds by default). A transaction of HD is idle only while the SHACL worker validates, and a validation can wait behind another in the worker (#165).
  - `query()` answers `503` `Database connection lost` when the connection ended during the query, as a transaction does.
- `tests/db/statement-reply-limit.e2e-spec.ts` (new), with a proxy between HD and PostgreSQL that can stop forwarding PostgreSQL's replies:
  - a write whose replies stop at `BEGIN`, at a statement under the validation lock, or at `COMMIT` answers `503` within the limit. A second write of the same instance, waiting in the process for the validation lock, then succeeds;
  - a read answers `503`, and the pool does not reuse the connection;
  - a statement that PostgreSQL cancels answers `StatementTimeout`, and the transaction keeps its connection;
  - a transaction left idle longer than the limit is ended by PostgreSQL, and another instance gets the validation lock.
- README, "Limits on waiting": both limits, and the item of #169 removed from "Not bounded yet".

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 79 files, 905 tests.
- With `main`'s `database.service.ts` all six new tests fail: the write cases time out after 20 seconds, still waiting.
- Each change below, applied alone, makes a new test fail:

  | Change | Failing tests |
  | --- | --- |
  | The timer does not end the connection | every case of a reply that never comes |
  | `BEGIN` without the limit | the case of `BEGIN` (and the later cases, whose proxy stays silent) |
  | `COMMIT` without the limit | the case of `COMMIT` |
  | No `idle_in_transaction_session_timeout` | the transaction left idle |
  | `query()` keeps answering `500` on a lost connection | the read |

## Remarks

- The limit is derived from `DB_STATEMENT_TIMEOUT_MS` instead of being a variable of its own: it only has to lie above `statement_timeout`, and #151 decides HD's request bounds.
- A `COMMIT` that gets no reply within the limit is not known to have taken effect or not; the existing log line of a transaction on a lost connection says so.
- `/health` checks the database through `pool.query` on a pool of its own, without this limit; a silent database still holds up a health check until TCP gives up.
- The README's "Reliability and consistency" still says that a connection with a statement in flight is noticed only when TCP gives up; that sentence is left for a follow-up, to keep this change to "Limits on waiting".
- The own review is still to come.
