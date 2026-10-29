# Caller-chosen text in the exception filter's log

## Summary

The review of the audit-line fixes (#50) found that `AllExceptionsFilter`, outside the audit lines, still logged caller-chosen text as it was. Fastify's `415` error quotes the `Content-Type` header in its message and stack. Node hands header bytes 0x80–0xFF over as Latin-1, so an authenticated client could put C1 controls (such as U+009B, a terminal's control sequence introducer) into an error line with a stack. Every log line of the filter also carried the full URL, which can hold data values. In a failing `/health` that is up to about 16 KB of query string from an unauthenticated caller. The filter now logs the route pattern, logs a request Fastify refused by its error code at warning level without the message or stack, and escapes what remains.

## Changes included

- `src/common/log-text.ts` (new): `escapeLogText` (the escaping of the audit lines, for plain text; line feeds and tabs can stay for a stack), `boundedText` and `routeForLog`, moved from `src/auth/audit-line.ts`, which now uses them and keeps its exports.
- `src/common/filters/all-exceptions.filter.ts`:
  - The log lines name `routeForLog(request)`: the matched pattern, or the bounded path of a request that matches no route.
  - A non-`HttpException` with a `4xx` status (Fastify refusing a request before HD's handler: `400` unparsable body, `413`, `415`) is logged as a warning `Refused request <status> on <method> <route>: <code>`, without the message and the stack. Until now it was an error with the stack.
  - The message of a handled `5xx` and the stack of an unexpected error are escaped. The response body is unchanged and still gives the caller its own path.
- `tests/common/all-exceptions.filter.spec.ts`:
  - the route pattern instead of the URL, and the bounded path;
  - a refused request logged by code only;
  - an escaped stack that keeps its lines;
  - a real Nest application with Fastify that answers a `Content-Type` with C1 controls with `415`, and whose log lines carry neither those characters nor the header text.
- `docs/api/api-layer.md`: the filter's log lines under "Error handling".

## Verification

- `npm run typecheck`; `npx vitest run` against a disposable PostgreSQL 16 container: 52 files, 459 tests pass.
- With the filter of `main` restored, the four new tests fail. Without escaping the stack, the stack test fails.

## Remarks

- Operators who watched for `Unhandled exception` lines on `413` or `415` now see `Refused request` warnings instead. These are the caller's errors, not HD's. The audit line of a write still records the status.
- The URL stays in the response body (`path`), which only goes to the caller who sent it.
