# Name the authenticating client certificate in the audit line

## Summary

The audit line of a request authenticated by a client certificate said `credential: certificate`, not which certificate. Whether a caller picks up its renewed certificate could therefore only be shown by waiting until the certificate it had before expired (up to about 8 hours after a renewal, with 24-hour certificates) and checking that its writes still authenticate. A caller restarted during a rollout begins that wait again with the certificate it started with, which happened in the consumers' previews after phase 2 on 2026-10-28. The audit line now names the certificate's fingerprint and expiry, so a write with a certificate renewed after the caller started shows the renewal was picked up at once. All fingerprints in the audit lines now have the form `step certificate fingerprint` prints, so they compare directly with a caller's certificate file.

## Changes included

- `src/auth/client-certificate.ts`: `normalizeFingerprint` turns Node's `fingerprint256` (`AB:CD:…`) into lowercase hex without colons; the presented certificate carries that form, so refusal and `certificate-ignored` lines use it too.
- `src/auth/request-context.ts`: `RequestClient.certificate` (`fingerprint`, `notAfter`) for `credential: certificate`.
- `src/auth/client-authenticator.ts`: a certificate that authenticates puts its fingerprint and expiry on the client.
- `src/auth/audit.interceptor.ts`: `clientFields` (client, credential and, with a certificate, `certificate: { fingerprint, notAfter }`) in the request line, which the `onResponse` hook also writes; `src/auth/client-auth.guard.ts` uses it for the `403` refusal line.
- `tests/tls/mtls.spec.ts`: the audit interceptor in the listener test; a read with `AUDIT_LOG_READS=true` names the certificate's fingerprint and expiry as `openssl` computes them, a bearer read names none, and a refusal names the presented certificate's fingerprint in the same form.
- Documentation: `docs/api/api-layer.md` (audit line, the readiness check before `required`), `README.md` (audit bullet), `docs/architecture/authentication-implementation-plan.md` (1b.2 as built, the consumer check).

## Verification

- `npm run typecheck`; `npx vitest run` against a disposable PostgreSQL 16 container: 50 files, 447 tests pass.
- On a certificate of a preview sidecar, `step certificate fingerprint` and the normalised `fingerprint256` give the same value.

## Remarks

- Additive for consumers: request lines gain a field, and the fingerprint in refusal and `certificate-ignored` lines changes form. The consumers' readiness tools do not read fingerprints from the audit lines (checked in their `scripts/`); they can use the new field to replace the wait for the previous certificate's expiry.
- The other fingerprints HD logs (its own server certificate, its database client certificate) keep Node's form; they are operator messages, not audit lines.
