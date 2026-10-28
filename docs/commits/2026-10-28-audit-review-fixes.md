# Fixes from the review of the certificate in the audit line

## Summary

An independent review of PR #47 (`22ec583`, the authenticating client certificate in the audit line) ran after it had been merged, from three lenses (correctness, security, tests and documentation), with every finding checked by a second agent. None was refuted. The main one: the documentation claimed that a single write with a certificate renewed after the caller started proves the caller picks up renewals. It does not: a caller that loads its certificate lazily at its first call shows the renewed certificate too, and the line names no process, so replicas and separate agents stay out of view. The wording now says what the fingerprint shows and keeps the wait for the previous certificate's expiry as the check that covers every process. The review also found a refusal line without the certificate, too few tests for the paths of #47, and an older weakness: the CN of a certificate that did not authenticate, which the caller chooses, reached the audit log unbounded and with characters that disguise a line in a log viewer.

## Changes included

- `src/auth/audit-line.ts` (new): `auditJson` writes every `Audit` line, escaping control characters beyond C0, format characters (bidirectional overrides, zero-width characters) and line or paragraph separators as `\uXXXX`, so a line parses to the same values; `boundedText` cuts a caller-chosen text to 256 characters, marked `…[truncated]`; `auditRoute` bounds the path of a request that matches no route.
- `src/auth/client-authenticator.ts`, `src/auth/audit.interceptor.ts`: the request, `refused` and `certificate-ignored` lines go through `auditJson` and `auditRoute`; the CN of a presented certificate and an unknown client id are bounded.
- `src/auth/client-auth.guard.ts`: the `400` refusal for an invalid `x-on-behalf-of` names the client with `clientFields` (credential and certificate), like the `403`.
- `src/auth/request-context.ts`, `src/auth/client-authenticator.ts`: the certificate on the request client carries `notAfter` as an ISO string, a copy, no longer the `Date` that the per-connection validity check uses.
- `tests/tls/mtls.spec.ts`: a write route; the certificate in the `403` and `400` refusal lines and in the line of a write Fastify answers itself (a body it cannot parse, logged by the `onResponse` hook); the exact fingerprint in the `certificate-ignored` line; a certificate whose CN holds a right-to-left override and a line separator gives an escaped line that parses to that CN. `tests/auth/audit-line.spec.ts` (new): escaping, including a format character outside the BMP, ordinary text unchanged, bounding by characters, the route.
- Documentation: `docs/api/api-layer.md` (what the fingerprint shows for the readiness check, the two meanings of `certificate` in a `refused` line, bounding and escaping), `docs/architecture/authentication-implementation-plan.md` (1b.2 "As built", the consumer check).

## Verification

- `npm run typecheck`; `npx vitest run` against a disposable PostgreSQL 16 container: 51 files, 453 tests pass.
- Mutations checked: the old `400` refusal line, `JSON.stringify` without escaping, and a request line without `clientFields` each make a new test fail.
- The review's experiments (Node 22): `JSON.stringify` leaves U+2028, U+2029, U+202E and U+0085 as they are; `getPeerCertificate()` returns them from a CN; TLS session resumption reports the original session's certificate.

## Remarks

- Correction to `2026-10-28-audit-certificate-fingerprint.md`: its Remarks say the consumers' readiness tools read no fingerprints from the audit lines. WebArchi's `scripts/lib/healthydata-certificates.mjs` does, from `refused` lines, and normalises both sides, so it kept working; its comment that HD logs the `AB:CD:…` form is outdated. OneDB-Scheduler reads none.
- The escaping changes nothing for a reader that parses the JSON. A reader that matched raw text containing one of those characters would now see an escape; none of the consumers does.
- The `401` line keeps `certificate` for the presented certificate (WebArchi reads `certificate.subject` and `certificate.fingerprint` there); the documentation now tells the two meanings apart by `credential`.
