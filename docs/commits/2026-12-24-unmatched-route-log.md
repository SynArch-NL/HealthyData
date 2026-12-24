# The log lines of an unmatched route name its path only

## Summary

Issue [#104](https://github.com/SynArch-NL/HealthyData/issues/104). For a request that matches no route, HD's log lines and audit lines named the URL with its query string, which can carry data values, such as a subject that a caller filters on. They now name the path only, as `docs/api/api-layer.md` said.

## Changes included

- `src/common/log-text.ts`: `routeForLog`, which the exception filter, the refusal of the pre-parsing authentication and the audit lines share, ends an unmatched path at the first `?` or `#`, as Fastify's router does, and then cuts it to 256 characters.
- `tests/auth/audit-line.spec.ts`: the forms of a URL. `tests/auth/pre-parsing-authentication.spec.ts` and `tests/common/all-exceptions.filter.spec.ts`: the two reproductions of the issue, in the audit line of a refusal and in the line of a request that Fastify refused.
- `docs/api/api-layer.md`: the sentence on these lines.

The `path` in the answer to the caller is unchanged: it is the caller's own URL.

## Verification

- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 2,452 tests passed, 133 files.
- The new tests fail without the change.
- **The independent review:** three reviewers (correctness and edge cases; security; tests and documentation), without a finding on this change. Among other things they sent some 600 requests over a socket, with every kind of request target and with bodies that Fastify refuses, and no log or audit line named a query string or a fragment.

## Remarks

- A path itself can carry a value as well, such as `/triples/urn:patient:42/unknown`. It stays in the line: without it the line would not say what was asked for, and the issue keeps it.
- Seen and left, on `main` too: a target in absolute form that matches no route is logged with its authority, also when that has credentials (`http://user:secret@host/…`). Clients send that form to a proxy, not to HD.
