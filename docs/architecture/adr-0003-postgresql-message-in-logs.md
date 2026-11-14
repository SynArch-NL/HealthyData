# ADR 0003: PostgreSQL's message stays in HD's logs

- Status: accepted (2026-11-14)
- Date: 2026-11-14
- Related: `docs/api/api-layer.md` ("Error handling"), `src/infrastructure/db/database.service.ts`, `src/common/log-text.ts`, ADR 0001

## Context

When a query fails, HD logs the statement with its placeholders, the SQLSTATE and the error's stack, whose first line is PostgreSQL's message. That message can quote a value, for example `invalid input syntax for type bigint: "abc"` for a value a caller sent. HD stores health data, so a quoted value can be personal data. The caller never receives the message; HD answers `Database query failed`.

Since 2026-10-28 the message is escaped and its first line cut to 256 characters. That keeps a log line from being disguised or flooded, but it does not keep a value out of the log.

## Decision

PostgreSQL's message stays in the log in every environment, escaped and with its first line cut to 256 characters, as it is now. The logging does not change.

## Consequences

- A value PostgreSQL quotes can reach the log. HD's logs therefore need the same protection as the data: who may read them, how long they are kept, and where they are sent.
- The full message stays available for finding the cause of a failure, also in production.
- A failed `ROLLBACK` and the connection check after a certificate reload are not yet logged with the same escaping and bound: [#88](https://github.com/SynArch-NL/HealthyData/issues/88).
- Changing what is logged is a new decision that supersedes this one.

## Options considered

- **Only the SQLSTATE, the constraint and the statement with its placeholders, in every environment.** No data values in any log, and less detail for finding a cause. Not chosen.
- **The same in production only, with the full message elsewhere.** No data values in production logs, and the full detail during development. Not chosen.
