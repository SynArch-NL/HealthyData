# Fixes from the review of the certificate in the audit line

## Summary

An independent review of PR #47 (`22ec583`, the authenticating client certificate in the audit line) ran after it had been merged, from three lenses (correctness, security, tests and documentation), with every finding checked by a second agent. None was refuted. The main one: the documentation claimed that a single write with a certificate renewed after the caller started proves the caller picks up renewals. It does not: a caller that loads its certificate lazily at its first call shows the renewed certificate too, and the line names no process, so replicas and separate agents stay out of view. The wording now says what the fingerprint shows and keeps the wait for the previous certificate's expiry as the check that covers every process. The review also found a refusal line without the certificate, too few tests for the paths of #47, and an older weakness: the CN of a certificate that did not authenticate, which the caller chooses, reached the audit log unbounded and with characters that disguise a line in a log viewer.

## Changes included

- `src/auth/audit-line.ts` (new): `auditJson` writes every `Audit` line, escaping control characters beyond C0, format characters (bidirectional overrides, zero-width characters) and line or paragraph separators as `\uXXXX`, so a line parses to the same values; `boundedText` cuts a caller-chosen text to 256 characters, marked `…[truncated]`; `auditRoute` bounds the path of a request that matches no route.
- `src/auth/client-authenticator.ts`, `src/auth/audit.interceptor.ts`: the request, `refused` and `certificate-ignored` lines go through `auditJson` and `auditRoute`; the CN of a presented certificate and an unknown client id are bounded.
- `src/auth/client-auth.guard.ts`: the `400` refusal for an invalid `x-on-behalf-of` names the client with `clientFields` (credential and certificate), like the `403`.
- `src/auth/request-context.ts`, `src/auth/client-authenticator.ts`: the certificate on the request client carries `notAfter` as an ISO string, a copy, no longer the `Date` that the per-connection validity check uses.
- `tests/tls/mtls.spec.ts`: a write route; the certificate in the `403` and `400` refusal lines and in the line of a write Fastify answers itself (a body it cannot parse, logged by the `onResponse` hook); the exact fingerprint in the `certificate-ignored` line; a certificate whose CN holds a right-to-left override and a line separator gives an escaped line that parses to that CN. `tests/auth/audit-line.spec.ts` (new): escaping, including a format character outside the BMP, ordinary text unchanged, bounding by characters, the route.
- Documentation: `docs/api/api-layer.md` (what the fingerprint shows for the readiness check, the two meanings of `certificate` in a `refused` line, bounding and escaping), `docs/architecture/authentication-implementation-plan.md` (1b.2 "As built", the consumer check), `README.md` (audit bullet).
- After this pull request's own review (three lenses, findings checked by a second agent):
  - the readiness wording again says that the wait counts per process from a renewal during its life, so that a process started after the last renewal waits for the next one, and that the line shows per request, not per process, which certificate authenticated;
  - `tests/tls/mtls.spec.ts` covers the escaping and bounding in the `certificate-ignored` line (a certificate of another root with the disguising CN, next to a bearer credential) and the bounded route of a `refused` and a `certificate-ignored` line on a 1000-character path;
  - `tests/auth/client-authenticator.spec.ts` (new) covers the bound on a presented CN through a socket that presents one longer than OpenSSL issues;
  - the test's `openssl` runs with `OPENSSL_WIN32_UTF8=1`, so that a native Windows build takes the non-ASCII subject as UTF-8;
  - the invisible characters in the test source are written as escapes.

## Verification

- `npm run typecheck`; `npx vitest run` against a disposable PostgreSQL 16 container: 52 files, 455 tests pass.
- Mutations checked: the old `400` refusal line, `JSON.stringify` without escaping, and a request line without `clientFields` each make a new test fail; after the second round also the unbounded CN, `JSON.stringify` in the `certificate-ignored` line, and the unbounded route in the `refused` and `certificate-ignored` lines.
- The review's experiments (Node 22): `JSON.stringify` leaves U+2028, U+2029, U+202E and U+0085 as they are; `getPeerCertificate()` returns them from a CN; TLS session resumption reports the original session's certificate.

## Remarks

- Corrections to `2026-10-28-audit-certificate-fingerprint.md`, which stays as the record of that commit:
  - Its Summary ("shows the renewal was picked up at once") and its Remarks (consumers can use the field "to replace the wait for the previous certificate's expiry") overstate what the fingerprint shows. It shows per request which certificate authenticated; the wait stays (see Summary above).
  - Its Remarks say the consumers' readiness tools read no fingerprints from the audit lines. WebArchi's `scripts/lib/healthydata-certificates.mjs` does, from `refused` lines, and normalises both sides, so it kept working; its comment that HD logs the `AB:CD:…` form is outdated. OneDB-Scheduler reads none.
- The escaping changes nothing for a reader that parses the JSON. A reader that matched raw text containing one of those characters would now see an escape; none of the consumers does.
- Two mutations survive by construction: escaping and bounding in the request line, and bounding the client id of an `unknown-client` refusal. A request line carries no caller-chosen text (its route is always a matched pattern, `x-on-behalf-of` is checked before), and a client id matches `CLIENT_ID_PATTERN` (at most 64 characters). They stay as defence in depth.
- Not in this pull request: `AllExceptionsFilter` still logs `request.url` and the stack of an error that is not an `HttpException` as they are. The stack of Fastify's `415` contains the `Content-Type` header, which an authenticated client can fill with C1 controls (Node reads header bytes as Latin-1); a failing `/health` logs its query string up to about 16 KB. A pull request of its own applies the same escaping and bound there.
- The `401` line keeps `certificate` for the presented certificate (WebArchi reads `certificate.subject` and `certificate.fingerprint` there); the documentation now tells the two meanings apart by `credential`.
