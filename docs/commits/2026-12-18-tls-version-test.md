# The TLS version test validates the certificate of its listener (#230)

## Summary

The test that HD refuses TLS 1.2 with `TLS_MIN_VERSION=TLSv1.3` connected to its listener without validating the served certificate. It now validates it, and checks that a TLS 1.2 handshake fails because of the protocol version, not merely that it fails.

## Changes included

- `handshake()` in `tests/tls/tls-context.spec.ts` trusts the certificate file of the listener, read at the time of the handshake, instead of passing `rejectUnauthorized: false`. The certificate is self-signed for `localhost`, so it is its own trust anchor, as in `get()` of the same file; read at each handshake, it also holds after the certificate is replaced.
- On an error, `handshake()` returns the code of the error. The two TLS 1.2 checks expect `ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION`, the alert the listener sends for a protocol version it does not take, instead of any error.
- The first TLS 1.3 check also compares the fingerprint of the served certificate, as the one after the replacement does.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents` and `npm test` against a disposable PostgreSQL: the 1,635 tests of the 98 test files pass, the 6 of `tests/tls/tls-context.spec.ts` among them. `npm run check:mutations`: 14 of 14 mutations rejected.
- The test fails where it should: with `TLS_MIN_VERSION=TLSv1.2` (a TLS 1.2 handshake succeeds); with a server name that the certificate does not hold (`ERR_TLS_CERT_ALTNAME_INVALID`, so the certificate is validated); and with both, where a TLS 1.2 handshake fails over the certificate only, which the old check would have let pass.
- `tests/` and `scripts/` open no TLS client connection with `rejectUnauthorized: false`. The three places left in `tests/` are expected values: two of the mapping of `DB_SSL_MODE=require` in `tests/db/pg-ssl-options.spec.ts`, and one of the options of the listener in `tests/tls/tls-context.spec.ts`.
- The own review, by two reviewers (correctness, edge cases and tests; security and documentation) and a third who tried to refute their findings, found four P3s and refuted none, all in the text around the change: this note named ADR 0001 for the reasoning about the listener, which is in the authentication plan; it said that `DB_SSL_MODE=require` follows libpq, which verifies the server when it has a root CA file, where HD does not; its list of the remaining `rejectUnauthorized: false` missed the expected options of the listener; and the issue and the pull request named code scanning alert 1, which closed when the merge of #229 moved the line, while the same finding is open as alert 7. All four are corrected here, in the issue and in the pull request.

## Remarks

- `rejectUnauthorized: false` in `src/` stays, by design (`docs/architecture/authentication-implementation-plan.md`): the listener requests a client certificate without refusing the handshake over it, so that the guard can answer `401` and `/health` stays reachable without one; and `DB_SSL_MODE=require` encrypts without verifying the server, so that a consumer can add its client certificate before it verifies the server, and is refused under `NODE_ENV=production`.
