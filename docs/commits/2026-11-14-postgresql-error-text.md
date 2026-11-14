# PostgreSQL's message stays in the log

## Summary

The open decision on logging a failed query is settled (#69): PostgreSQL's message stays in the log, escaped and cut to 256 characters as it is now, rather than only its SQLSTATE. The logging does not change.

## Changes included

- `docs/architecture/README.md`: a row that records the decision and its date, linking the description of the logging.
- `docs/api/api-layer.md`, "Error handling": refers to the index for this decision.

## Verification

- Documentation only; no code or tests are affected.
- The new links resolve.
