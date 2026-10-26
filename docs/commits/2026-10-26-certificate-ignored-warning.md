# Report a client certificate that the bearer credential stood in for

## Summary

A review of the certificate renewals in the consumers' previews (phase 1b.2, `TLS_CLIENT_CERT=optional`) found that a caller whose client certificate no longer authenticates, for example because it failed to pick up a renewal, falls back to its bearer secret without a trace: HD served the request as the same client, and the audit line only showed `credential: bearer` for writes. Before the consumers switch to `required`, that must be visible. HD now writes a warning when the bearer credential authenticates a request whose connection presented a certificate that did not. The review also found that step-ca checks its certificate policy only when it signs, not when it renews; the PKI documentation now says so.

## Changes included

- `src/auth/client-authenticator.ts`: under `optional`, `authenticate` returns the presented certificate that did not authenticate the request as `ignoredCertificate` (`reason` `certificate-not-verified`, or `certificate-expired` for a connection that outlived its certificate; CN, fingerprint, OpenSSL error), whatever the bearer path decides. `logIgnoredCertificate` writes one warning `{"event":"certificate-ignored",…}` with logger context `Audit` per connection (the certificate is the connection's); the request is served and audited as usual. `refusalDetails` adds `ignoredCertificate` to a refusal line, so a `401` for a request with an unusable certificate and no valid bearer credential names the certificate.
- `src/auth/client-auth.guard.ts` and `src/auth/pre-parsing-authentication.ts`: log the ignored certificate after a successful authentication, in the `onRequest` hook too, so that a request that Fastify answers before the guard (`400`, `404`, `413`) is covered; the per-connection set keeps it at one line. Under `AUTH_DISABLED=true` (refused in production) the anonymous client standing in also triggers it, with `credential: none`.
- `tests/tls/mtls.spec.ts`: one warning for two requests on one keep-alive connection, one more for a new connection with the same certificate and client (so the line is per connection) and for one with a certificate for server authentication only, one for a request to a route that does not exist (logged by the `onRequest` hook), one for the anonymous client under `AUTH_DISABLED`, none without a certificate or with one that authenticates, the refusal line with `ignoredCertificate`, and the warning with `certificate-expired` plus `Connection: close` for a connection that outlived its certificate under `optional`. The log helper uses one spy per test.
- Documentation: `docs/api/api-layer.md` (client certificates), `docs/operations/pki.md` (the policy is checked at signing, not at renewal; restart the sidecars after introducing or narrowing a policy), `docs/architecture/authentication-implementation-plan.md` (1b.2 as built).

## Verification

- `npm run typecheck`; `npx vitest run tests` against a disposable PostgreSQL 16 container: 49 files, 440 tests pass. Without the call in the `onRequest` hook the new 404 case fails (checked by removing it).
- The claim about step-ca: `authority/tls.go` at tag v0.30.2, `renewContext` calls only `constraintsEngine.ValidateCertificate` (comment `TODO(hslatman,maraino): consider adding policies too`), while signing calls `isAllowedToSignX509Certificate`, which includes `policyEngine.IsX509CertificateAllowed`.

## Remarks

- No change under `off` or `required`: under `off` no certificate is asked for, under `required` an unusable certificate is already refused with its reason.
- The consumers' check before `required`: after each caller has run through a renewal and past the expiry of the certificate it had before (about 8 hours after the renewal), no `certificate-ignored` warnings for it and its writes with `credential: certificate`. Before that expiry a caller that kept its old certificate still authenticates with it, so the check proves nothing earlier.
- A review of this change (three lenses, each finding checked by a second agent) led to the hook call, the documented `AUTH_DISABLED` case, the timing of the consumers' check, the host guidance in `pki.md`, the README and two more tests.
