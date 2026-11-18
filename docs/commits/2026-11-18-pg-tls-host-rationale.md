# The reason for HD's own PostgreSQL server-name check

## Summary

Issue [#99](https://github.com/SynArch-NL/HealthyData/issues/99). With `DB_SSL_MODE=verify-full`, HD checks the name in PostgreSQL's certificate itself, against `DB_HOST`, or `DB_SSL_SERVERNAME` when `DB_HOST` is an IP address (`pgVerifiedName`). The reason given for that in three places was that node-postgres hands Node a socket without a host name, so that Node checks an IP host's certificate against `localhost`. Since node-postgres 8.23.1, which HD's lockfile has since [#90](https://github.com/SynArch-NL/HealthyData/issues/90), `upgradeToSSL` passes `host` to `tls.connect`, and for a DNS name `servername` too. The three places now give a reason that holds for every version `package.json` allows. Behaviour does not change.

## Changes included

- `src/infrastructure/db/pg-ssl-options.ts`: the comment above `pgSslOptions`.
- `tests/db/pg-ssl-options.spec.ts`: the comment in "checks the server certificate against DB_HOST, and against DB_SSL_SERVERNAME only for an IP host".
- `docs/architecture/authentication-implementation-plan.md`, "Mapping".

All three say:

- Node checks the certificate against `servername`, else `host`, else `localhost`.
- Before 8.23.1, node-postgres passed no `host`, so an IP host was checked against `localhost`; since then Node would check the same name as HD.
- HD keeps its own check, which ignores the name Node passes, so that the verified name does not depend on the node-postgres version (`package.json` allows it from 8.13.1) and is decided in one place.

## Verification

- `node_modules/pg/lib/connection.js` (8.23.1): `upgradeToSSL(host, …)` builds the options with `socket` and `host`, merges HD's `ssl` options, and then sets `servername` to the host for a DNS name, never for an IP address.
- `tests/db/pg-ssl-options.spec.ts` and `npm run typecheck` pass; no code changes.

## Remarks

- Raising the minimum version of `pg`, which would make HD's own check redundant for the IP case, is not part of this change.
