# The audit line of a write is written at every LOG_LEVEL and says whether the write was committed

## Summary

Issue [#128](https://github.com/SynArch-NL/HealthyData/issues/128). ADR 0001 (decision 4) relies on one audit line per write, but there were three gaps:

- The line was written with the application's logger at level `log`, so `LOG_LEVEL=warn` dropped every write's line and `LOG_LEVEL=error` the refusals too.
- The line's `status` was the HTTP answer, so a write that committed and then failed in its read-back looked like a failed write.
- No line named the address of the caller.

Now:
- The audit lines go to a logger of their own (`auditLog`, a `ConsoleLogger` in the application's format with fixed levels), which every `LOG_LEVEL` writes.
- `TripleService` records a commit for the request after each write's transaction (`markCommitted()`), and a write's line carries `committed`.
- Every audit line carries `peer`, the TCP peer of the connection as HD sees it, taken when the request arrives. That is a choice, recorded as an amendment of ADR 0001: HD's callers are services, so when nothing forwards in between the address shows where a credential was used from.

## Changes included

- `src/auth/audit-line.ts`: `auditLog`, `rememberPeer` (called first in the `onRequest` hook, because Node forgets the address once the connection closes) and `auditPeer`.
- `src/auth/audit.interceptor.ts`, `src/auth/client-authenticator.ts`, `src/auth/pre-parsing-authentication.ts`: the `request`, `refused` and `certificate-ignored` lines on `auditLog`, with `peer`; `committed` in a write's line. `writeRefusalLine`, which a handler uses for a refusal of its own (#125), writes on `auditLog` too.
- `src/auth/request-context.ts`: `markCommitted()` and `wasCommitted()`.
- `src/infrastructure/onedb-triples/triple.service.ts`: a commit is recorded after the single write, the all-or-nothing batch, each best-effort item and a transaction that is no dry run.
- Tests:
  - `tests/auth/audit.interceptor.spec.ts`: the line at `LOG_LEVEL=warn` and `error` while an application line is hidden; a committed write that answers 500 against one that was not committed.
  - `tests/auth.e2e-spec.ts`:
    - `POST /triples` whose read-back fails answers 500, is stored, and its line says `committed: true`;
    - on every write route, a write refused inside its transaction and a dry run say `committed: false`;
    - a transaction's commit says `committed: true`, and so does a batch whose read-back fails.
  - `tests/auth/pre-parsing-authentication.spec.ts`: a caller that hangs up before its line is written is still named by `peer`.
  - The `LOG_LEVEL` tests also check a refusal line with its `peer`, and a read line has no `committed`.
  - The spies of the audit tests (`audit.interceptor`, `pre-parsing-authentication`, `auth.e2e`, `tls/mtls`) on `auditLog`, and their exact lines with `peer` and `committed`.
- README ("Authentication, scopes and TLS"), `docs/api/api-layer.md` (the example line and what it guarantees), `AGENTS.md`, ADR 0001 (an amendment of decision 4, named in its status and in the decision index), the authentication plan.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16.
- With the previous logger (`new Logger('Audit')`), the `LOG_LEVEL` tests fail.
- Own review: two reviewers (correctness and security; tests and documentation), then a reviewer who tried to refute every finding. These stood and are fixed:
  - **A caller that hung up before its line was written left the line without `peer`.** Node forgets the address once the connection closes, so a credential holder could hide where it wrote from.
  - **The documents promised more than the code does:** a 5xx for "a lost connection", `peer` as the calling host behind any forwarding, and `committed: false` without the case of a `COMMIT` whose outcome is unknown.
  - **The tests covered `committed: true` on `POST /triples` only.** Mutants that marked a dry run, marked before the transaction or did not mark a transaction passed.
  - **The `LOG_LEVEL` tests covered request lines only.** Nothing checked `peer` in a refusal, or that a read line has no `committed`.
  - **The authentication plan, ADR 0001's status and the decision index** did not name the amendment.

## Remarks

- A refusal the guard writes before any handler runs has no `committed`, because nothing ran.
