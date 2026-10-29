# Fixes from the review of the exception filter's log text

## Summary

PR #51 got its own review from three lenses (correctness, security, tests and documentation), and a second agent checked every finding. All nine findings were confirmed, some partly. None was refuted. The main one was outside the diff but within the goal of the pull request. `DatabaseService` logged the stack of a PostgreSQL error as it was, and PostgreSQL quotes a refused value in its message. A route parameter that is no bigint (`GET /triples/x%1b%5b31m%0d%0a…`, decoded by the router) therefore wrote a terminal escape and a forged line into the log. The review also found that the filter kept line feeds in a stack's first line, which is the message.

## Changes included

- `src/common/log-text.ts`:
  - `stackForLog` escapes the first line of a stack completely and cuts it to 256 characters, line feeds included. Only the frames keep their line breaks.
  - A stack whose first line no longer matches the error is escaped completely and cut to 4096 characters.
  - `boundedText` takes an optional length.
- `src/infrastructure/db/database.service.ts`: the four error lines (failed query, failed transaction, failed ping, pool error) log `stackForLog(error)`.
- `src/common/filters/all-exceptions.filter.ts`:
  - the unexpected error's stack goes through `stackForLog`;
  - the message of a handled `5xx` is cut to 256 characters before it is escaped;
  - the comment names which refused requests reach the "Refused request" line.
- Tests:
  - `tests/common/log-text.spec.ts` (new): escaping, bounding, the stack's first line and frames, the unmatched stack.
  - `tests/db/database-error-log.spec.ts` (new): a failed query and a failed transaction whose PostgreSQL message quotes ESC, CR, LF and C1.
  - `tests/common/all-exceptions.filter.spec.ts`:
    - URLs that differ from the route pattern in the refused and unexpected branches;
    - refused requests whose code is missing, too long or not plain;
    - a handled `5xx` with a worker message to bound and escape;
    - a line feed in an unexpected error's message.
- `docs/api/api-layer.md`:
  - which refused requests are logged by code (an empty JSON body, a wrong `Content-Length`, one above the limit, an unsupported media type); invalid JSON is a `400` that Nest makes and HD does not log;
  - the stack's first line, and `DatabaseService`'s stacks;
  - a `415` row in the status table.

## Verification

- `npm run typecheck`; `npx vitest run` against a disposable PostgreSQL 16 container: 54 files, 469 tests pass.
- Mutations checked, each caught by a test:
  - the old stack escaping that keeps line feeds in the first line;
  - `error.stack` restored in `DatabaseService`;
  - the URL instead of the pattern in the refused and unexpected branches;
  - no escaping of a `5xx` message;
  - an `errorCode` that accepts any string.

## Remarks

- Correction to `2026-10-28-exception-filter-log-text.md`: "a body it cannot parse (`400`)" is not a refused request that reaches the line. Nest turns invalid JSON into a `BadRequestException`, which is not logged. Only an empty JSON body, a wrong `Content-Length` or an aborted body give "Refused request 400".
- Not done here, each better as a pull request of its own:
  - **Ids checked before the database.** Route parameters such as `:tripleId` reach PostgreSQL with only a non-empty check, so a value that is no bigint gives a `500` ("Database query failed") rather than a `400`. Checking them (`^[1-9]\d{0,18}$`, at most the largest bigint) changes API behaviour.
  - **A fitting message for a refused request.** A `400` or `415` that Fastify refuses answers with the message "Internal server error"; a message per status would fit better.
- PostgreSQL messages can also quote data values, for example in a unique-constraint violation. They are now escaped and bounded, but still logged; logging only the SQLSTATE is the stricter option if that is wanted.
