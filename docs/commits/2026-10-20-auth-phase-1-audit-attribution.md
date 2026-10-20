# Audit line and PostgreSQL attribution (authentication phase 1, step 5)

## Summary

Step 5 of phase 1 of the authentication plan (ADR 0001, decision 4): every write is logged with the client that made it and the end user it acted for, and every transaction tells PostgreSQL the same, so that a mutation stays attributable to a service and a person without HD knowing roles.

## Changes included

- `src/auth/audit.interceptor.ts` (new, `APP_INTERCEPTOR`): one JSON line with logger context `Audit` per request to a write route (`triples:write`, `triples:transaction`), and per read with `AUDIT_LOG_READS=true`: `client`, `credential`, `mutationToken` when the deprecated token was used, `onBehalfOf`, `method`, the route pattern, `status`, `durationMs`, and the counts of the response (`inserted`, `deleted`, `batchSize`, `failed`, `dryRun`). Failed requests are logged with their status; the guard logs its own refusals.
- `src/infrastructure/db/database.service.ts`: after `BEGIN`, when the request has a client, `SELECT set_config('hd.client', $1, true), set_config('hd.on_behalf_of', $2, true), set_config('application_name', $3, true)` with the client id, `x-on-behalf-of` (empty when absent) and `hd:<clientId>` truncated to 63 characters. All three are local to the transaction.
- `src/auth/auth.module.ts`: registers the interceptor.
- Tests: `tests/auth/audit.interceptor.spec.ts` (new: the line and its counts per kind of write, the status of a failed write, reads only with `AUDIT_LOG_READS`, the route pattern instead of the URL), `tests/db/database-attribution.spec.ts` (new: the statement right after `BEGIN`, nothing outside a request, the 63-character limit), and in `tests/auth.e2e-spec.ts` a batch with `x-on-behalf-of` that sees `hd.client`, `hd.on_behalf_of`, `application_name` and `pg_stat_activity.application_name` inside its transaction, and nothing on the connection afterwards, plus its audit line.
- `docs/architecture/authentication-implementation-plan.md`: the audit line as built.

## Verification

- `npm run typecheck`, `npm run build`; `npx vitest run tests` against a disposable PostgreSQL 16 container: 40 files, 278 tests pass.
- HD's development stack (`-p hd-phase1`): an all-or-nothing batch of 4,000 triples with a write client and `x-on-behalf-of: urn:user:acceptance` (201 after 4.8 s); `pg_stat_activity` polled from the database host group showed `application_name = hd:acc-writer` while it ran, and the log has `{"event":"request","client":"acc-writer","credential":"bearer","onBehalfOf":"urn:user:acceptance","method":"POST","route":"/triples/batch","status":201,"durationMs":4692,"batchSize":4000,"inserted":4000,"failed":0}`.

## Remarks

- The audit line goes through Nest's logger at level `log`; `LOG_LEVEL=warn` or `error` suppresses it (refusals are warnings and stay).
- Reads outside a transaction (`pool.query`) carry no attribution; every write runs in a transaction.
