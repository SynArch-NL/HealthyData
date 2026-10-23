# Verify the server name for an IP address in DB_HOST

## Summary

With `DB_SSL_MODE=verify-full` and an IP address in `DB_HOST`, the server certificate was checked against the name `localhost` instead of that address: node-postgres connects the socket itself and hands it to Node's `tls.connect` without a host name, and sets `servername` only for a DNS host, so Node falls back to `localhost`. A PostgreSQL certificate with a `localhost` SAN from the same CA would then have passed for any address. The stack test of phase 1b.1 showed it (`Host: localhost. is not in the cert's altnames`). `verify-full` now checks the name itself.

## Changes included

- `src/infrastructure/db/pg-ssl-options.ts`: `pgVerifiedName` returns `DB_HOST`, or `DB_SSL_SERVERNAME` when `DB_HOST` is an IP address (for a DNS host node-postgres verifies `DB_HOST` and the override keeps having no effect, as documented). The `verify-full` options carry `checkServerIdentity`, which runs Node's `tls.checkServerIdentity` against that name, whatever host name Node passes. `PgSslSettings` includes `DB_HOST`. `servername` is still passed only when `DB_SSL_SERVERNAME` is set.
- `src/validation/env.schema.ts`: comment.
- `tests/db/pg-ssl-options.spec.ts`: the options carry `checkServerIdentity`; against a certificate with `DNS:postgres.hd-dev.test` and `IP Address:10.0.0.5` it accepts the DNS host, the listed IP, an unlisted IP with `DB_SSL_SERVERNAME=postgres.hd-dev.test`, and refuses another DNS host, an unlisted IP, a wrong override, and an override next to a DNS host; `pgVerifiedName` for both cases.

## Verification

- `npm run typecheck`; `npx vitest run tests/db`; the full suite and the stack test with the next commit.

## Remarks

- No configuration changes. A DNS `DB_HOST`, as in every stack, is verified exactly as before.
