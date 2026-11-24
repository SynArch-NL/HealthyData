# A lost database connection of a transaction answers 503 instead of ending HD

## Summary

Issue [#119](https://github.com/SynArch-NL/HealthyData/issues/119). `DatabaseService.transactionOn` checked a client out of the pool without listening for its `'error'` event. pg-pool listens only while a client is idle, and node-postgres emits `'error'` on the client when its connection ends between two queries, so a PostgreSQL restart or failover, a terminated backend or a network reset while a transaction waited (up to `SHACL_MUTATION_TIMEOUT_MS` while the worker validates a write, `SHACL_AUDIT_TIMEOUT_MS` for an audit) ended the process and every request in flight.

The transaction now listens for the duration of the checkout. The error is logged once; the transaction's next query fails and the transaction answers `503` `Database connection lost` (a `4xx` that the callback throws stays what it is); the client is released with the error, so pg-pool removes it, and the next transaction gets a new connection. What HD does on any other uncaught exception is recorded: it ends, as Node does by default, and a supervisor restarts it.

## Changes included

- `src/infrastructure/db/database.service.ts`: the listener, no `ROLLBACK` on a dead connection (and no error line for one that fails because the connection is ending), the `503`, a log line for an error of `BEGIN`, the attribution or `COMMIT` on a lost connection that says when the outcome of `COMMIT` is unknown, and the release with the error.
- `tests/db/connection-loss.spec.ts` (new): with a stand-in client that emits the events as node-postgres does, the `503`, no `ROLLBACK`, one log line, the release with the error, no listener left behind, a loss during `COMMIT`, and a `4xx` of the callback that stays a `4xx`.
- `AGENTS.md` ("Layers"): what `transaction()` answers on a lost connection.
- `tests/db/connection-loss.e2e-spec.ts` (new): terminates the backend of an open transaction between two queries and checks the `503`, that the process keeps running and that the next transaction succeeds.
- `tests/db/database-attribution.spec.ts`, `tests/db/database-error-log.spec.ts`, `tests/db/pool-rotation.spec.ts`: their stand-in clients get `on` and `off`, as a pg client has.
- README ("Reliability and consistency"), `docs/api/api-layer.md` (the `503` row) and a row in `docs/architecture/README.md` for the choice on uncaught exceptions.

## Verification

- Without the change to `src/`, the new test fails with node-postgres's unhandled `'error'` (`terminating connection due to administrator command`, SQLSTATE `57P01`); with it, it passes.
- `npm run typecheck` passes; the full suite passes against a disposable PostgreSQL 16.
- Own review (correctness, security, tests and documentation, then a reviewer who tried to refute each finding): six findings stood and are fixed. The 503 branch logged nothing for an error of `COMMIT` on a lost connection; a `ROLLBACK` queued on an ending connection logged a misleading error; only the main path was tested, so dropping `client.off`, the log dedupe or the 4xx pass-through went unnoticed; `AGENTS.md` still said every other error becomes a 500; the note claimed a restart policy that #150 has not decided; and the documents promised a 503 for a network that goes silent. A seventh, that a transaction without a connection answers 500, was refuted as a regression and is left to #120.

## Remarks

- When the connection ends during `COMMIT` itself, the client cannot tell whether the transaction was committed; the `503` says so in `docs/api/api-layer.md`.
- The Docker stack's `npm run dev` does not restart HD after a crash until a file changes. How HD runs outside the development stack, including what restarts it after a crash, is decided in [#150](https://github.com/SynArch-NL/HealthyData/issues/150).
- A transaction that cannot get a connection at all, while PostgreSQL is down or starting, still answers 500; that, and a connection that goes silent without being closed, belong to the bounds on waiting of [#120](https://github.com/SynArch-NL/HealthyData/issues/120).
