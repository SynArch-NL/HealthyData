# PostgreSQL's message stays in the log

## Summary

The open decision on logging a failed query is settled (#69): PostgreSQL's message stays in the log in every environment, escaped and with its first line cut to 256 characters as it is now, rather than only its SQLSTATE. Because a quoted value can reach the log, the decision touches security, so it is recorded as ADR 0003. The logging does not change.

## Changes included

- `docs/architecture/adr-0003-postgresql-message-in-logs.md`: new ADR with the context, the decision, its consequences and the options not chosen.
- `docs/architecture/README.md`: ADR 0003 in the table of ADRs.
- `docs/api/api-layer.md`, "Error handling": refers to ADR 0003, and notes that a failed `ROLLBACK` is not yet logged this way.

## Verification

- Documentation only; no code or tests are affected.
- The new links resolve.
- One light review, its findings checked for refutation by a second agent. Fixed: the record now says what was accepted (a quoted value can reach the log) and which options were not chosen, and this note names the review. Refuted: that the reference in `docs/api/api-layer.md` goes beyond the issue. Its point that the decision belongs in an ADR was refuted at first.
- The external review raised that point again, and that the record promised the escaping for a failed `ROLLBACK`, which the code does not give. Both are fixed: ADR 0003 replaces the row in the index, and the ADR and `docs/api/api-layer.md` name the exceptions.
- A second light review, of the change to ADR 0003: fixed that the connection check after a certificate reload is an exception too, and this note's account of the reviews. Refuted: that the option for production only lists no cost, and that the context names the wrong answer to the caller.

## Remarks

- The review also found that a failed `ROLLBACK` is logged without the escaping and bound of the other database errors. That is code, outside this decision: [#88](https://github.com/SynArch-NL/HealthyData/issues/88).
