# A statement whose reply never comes ends its connection within a limit

## Summary

Issue [#169](https://github.com/SynArch-NL/HealthyData/issues/169). Since #120 every wait of a request has a limit as long as PostgreSQL answers. A statement whose reply never came was still unbounded on HD's side. Two cases: a server or proxy that kept the connection open without answering, which acknowledges HD's data and keepalive probes so that TCP never gives up; and a host that had gone while HD's data was unacknowledged, which TCP gives up on only after minutes. A write stuck that way held the validation lock's queue in the process, so every other write of the instance answered `503` `LockTimeout` meanwhile. A transaction that an HD process left behind when it went kept holding the validation lock for other instances until PostgreSQL noticed the connection was dead.

HD now waits at most `DB_STATEMENT_TIMEOUT_MS` plus five seconds for the reply to a statement. That includes `BEGIN`, the attribution, `COMMIT`, `ROLLBACK` and the database check of `GET /health`. After that it ends the connection itself: pg fails the statement and emits `'error'`, the transaction answers `503` `Database connection lost` along its existing path, and the pool drops the client. A read through `query()` whose connection HD ends this way now answers the same `503`, instead of `500` `Database query failed`. PostgreSQL also ends a session of HD that stays idle in a transaction for longer than the longest validation (`idle_in_transaction_session_timeout`). That releases the lock of a transaction an HD process left behind, or that HD can no longer reach.

## Changes included

- `src/infrastructure/db/database.service.ts`:
  - `withReplyLimit` runs one statement with a timer. When the timer expires, it logs a warning and ends the connection at once (`endConnection` destroys the socket; `client.end()` would wait for a peer that may never answer). `executeQuery`, `BEGIN`, the attribution, `COMMIT`, `ROLLBACK` and the health check (`checkHealth`, on the health pool's connection) run through it.
  - The limit is `DB_STATEMENT_TIMEOUT_MS` plus `REPLY_GRACE_MS` (5,000 ms). It lies above `statement_timeout`, so a statement that PostgreSQL cancels is still answered by PostgreSQL (`503` `StatementTimeout`, connection kept).
  - The pools set `idle_in_transaction_session_timeout` to `SHACL_AUDIT_TIMEOUT_MS` + `SHACL_MUTATION_TIMEOUT_MS` + 5,000 ms (335 seconds by default), at most 2,147,483,647 ms, the largest value PostgreSQL takes. A transaction of HD is idle only while the SHACL worker validates, and a validation can wait behind another in the worker (#165).
  - `query()` answers `503` `Database connection lost` when HD ended the connection during the query, as a transaction does.
- `tests/db/statement-reply-limit.e2e-spec.ts` (new), with a proxy between HD and PostgreSQL that can stop forwarding PostgreSQL's replies, at once or from a given statement on, and that every case leaves forwarding again:
  - a write whose replies stop at `BEGIN`, at a statement under the validation lock, or at `COMMIT` answers `503` within the limit. A second write of the same instance, waiting in the process for the validation lock, then succeeds;
  - a transaction whose reply to `ROLLBACK` stops (its callback fails after the replies stop) answers `503` within the limit, and the next write succeeds;
  - a transaction of a request's client whose reply to the attribution stops answers `503` within the limit;
  - a read answers `503`, and the pool does not reuse the connection;
  - the health check answers `Database is unavailable` within the limit, and the next check is `ok`;
  - a statement that PostgreSQL cancels answers `StatementTimeout`, and the transaction keeps its connection;
  - a transaction left idle longer than the limit is ended by PostgreSQL, and another instance gets the validation lock;
  - with `SHACL_AUDIT_TIMEOUT_MS=2147483647`, the session limit is 2,147,483,647 ms and connections still start.
- README, "Limits on waiting": both limits, what happens to the writes behind a hung statement and when PostgreSQL does not see the connection end, the health check, and the item of #169 removed from "Not bounded yet"; "Reliability and consistency": when a connection with a statement in flight is noticed.
- `docs/api/api-layer.md` (the `503` row) and AGENTS.md: the reply limit, for transactions, reads and `GET /health`, answered without a `code`.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 79 files, 932 tests, with `main` merged in.
- With `main`'s `database.service.ts`, nine of the ten new tests fail, each on its own: the seven cases of a reply that never comes wait until the test's time limit of 20 seconds, and the two of the idle limit find no such setting. The tenth, a statement that PostgreSQL cancels, passes on `main`: it guards that the reply limit stays above `statement_timeout`.
- Each change below, applied alone, makes exactly the named tests fail:

  | Change | Failing tests |
  | --- | --- |
  | The timer does not end the connection | the seven cases of a reply that never comes |
  | `BEGIN` without the limit | the case of `BEGIN` |
  | The attribution without the limit | the case of the attribution |
  | `COMMIT` without the limit | the case of `COMMIT` |
  | `ROLLBACK` without the limit | the case of `ROLLBACK` |
  | The health check without the limit | the case of the health check |
  | No `idle_in_transaction_session_timeout` | the transaction left idle, and the largest value |
  | The session limit not capped | the largest value |
  | `query()` keeps answering `500` on a lost connection | the read |

## Remarks

- The limit is derived from `DB_STATEMENT_TIMEOUT_MS` instead of being a variable of its own: it only has to lie above `statement_timeout`, and #151 decides HD's request bounds.
- A `COMMIT` that gets no reply within the limit is not known to have taken effect or not; the existing log line of a transaction on a lost connection says so.
- A read whose backend PostgreSQL itself ends (`pg_terminate_backend`, a restart) still answers `500` `Database query failed`, as on `main`: pg fails the read on PostgreSQL's FATAL error before the connection's end is reported. A transaction answers `503` in that case, through its `ROLLBACK`.
- When PostgreSQL does not see HD end the connection (the network dropped its state), or the backend is blocked sending a large reply, the backend keeps the validation lock until the idle limit or its own TCP ends it; the README says so.
- **Own review:** one reviewer for correctness, concurrency, edge cases and security, one for tests and documentation, and each finding then checked by a separate refuter, who confirmed all nine (one lowered from P2 to P3). Fixed:
  - **README.** It overstated that the writes behind a hung statement go on, and that the idle limit ends only a transaction left behind. It also still said a statement in flight is noticed only when TCP gives up. All three are corrected.
  - **The session limit** could exceed PostgreSQL's maximum and stop every connection; it is now capped.
  - **`GET /health`** had no reply limit; it runs through it now.
  - **`api-layer.md` and AGENTS.md** did not name reads or the new limit.
  - **This note** claimed too much for reads, and claimed that all new tests fail on `main`.
  - **The tests.** A failing case left the proxy silent for the rest; `ROLLBACK` and the attribution had no case.

