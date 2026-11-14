# PostgreSQL's message stays in the log

## Summary

The open decision on logging a failed query is settled (#69): PostgreSQL's message stays in the log, escaped and cut to 256 characters as it is now, rather than only its SQLSTATE. The logging does not change.

## Changes included

- `docs/architecture/README.md`: a row that records the decision and its date, linking the description of the logging.
- `docs/api/api-layer.md`, "Error handling": refers to the index for this decision.

## Verification

- Documentation only; no code or tests are affected.
- The new links resolve.
- One light review, its findings checked for refutation by a second agent. Fixed: the row now records what was accepted (a quoted value can reach the log) and which options were not chosen, and this note names the review. Refuted: that the decision should be an ADR, that the reference in `docs/api/api-layer.md` goes beyond the issue, and that its link should carry an anchor.

## Remarks

- The review also found that a failed `ROLLBACK` is logged without the escaping and bound of the other database errors. That is code, outside this decision: [#88](https://github.com/SynArch-NL/HealthyData/issues/88).
