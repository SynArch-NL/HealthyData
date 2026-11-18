# The reason for HD's own PostgreSQL server-name check

## Summary

Issue [#99](https://github.com/SynArch-NL/HealthyData/issues/99). With `DB_SSL_MODE=verify-full`, HD checks the name in PostgreSQL's certificate itself, against `DB_HOST`, or `DB_SSL_SERVERNAME` when `DB_HOST` is an IP address (`pgVerifiedName`). The reason given for that in four places was that node-postgres hands Node a socket without a host name, so that Node checks an IP host's certificate against `localhost`.

Since node-postgres 8.23.1, which HD's lockfile has since [#90](https://github.com/SynArch-NL/HealthyData/issues/90), `upgradeToSSL` also passes `host` to `tls.connect`; it already set `servername` for a DNS name before. The four places now give a reason that holds for every version `package.json` allows. Behaviour does not change.

## Changes included

- `src/infrastructure/db/pg-ssl-options.ts`: the comment above `pgSslOptions`.
- `tests/db/pg-ssl-options.spec.ts`: the comment in "checks the server certificate against DB_HOST, and against DB_SSL_SERVERNAME only for an IP host".
- `docs/architecture/authentication-implementation-plan.md`, "Mapping".
- `docs/operations/pki.md`, "Database connection", which also advised consumers.

Together they say:

- **What Node checks:** `servername`, else `host`, else the DNS name the socket connected to, else `localhost`. node-postgres sets `servername` to a DNS `DB_HOST` itself, replacing HD's.
- **Before 8.23.1:** Node checked an IP address without `DB_SSL_SERVERNAME` against `localhost`, so without HD's check a certificate for `localhost` would have passed. Since 8.23.1 it checks the IP address, the same name as HD.
- **Why HD keeps its own check:** the check ignores the name Node passes, so the verified name does not depend on the node-postgres version (`package.json` allows it from 8.13.1) and is decided in one place.
- **For a consumer that connects by IP with node-postgres before 8.23.1:** pass the name as `servername`, or check it itself.

## Verification

- `node_modules/pg/lib/connection.js` (8.23.1): `upgradeToSSL(host, …)` builds the options with `socket` and `host`, merges HD's `ssl` options, and then sets `servername` to the host for a DNS name, never for an IP address. 8.13.1, 8.22.0 and 8.23.0 do the same without `host`.
- `tests/db/pg-ssl-options.spec.ts` and `npm run typecheck` pass; no code changes.
- **Own review** (one reviewer for correctness, security and documentation, then a reviewer who tried to refute each finding).
  - **The core claim holds.** It was measured with a fake PostgreSQL TLS endpoint, the real pg 8.23.1 `Connection` and the option shape of older versions: since 8.23.1 Node checks the same name as `pgVerifiedName` in all four cases (a DNS host and an IP host, each with or without `DB_SSL_SERVERNAME`).
  - **Fixed here:**
    - `docs/operations/pki.md` was a fourth place, and #99 was widened to it;
    - the first wording made `servername` for a DNS name look new in 8.23.1, missed the `socket._host` step of Node's fallback, and said `localhost` without the condition "without `DB_SSL_SERVERNAME`";
    - the plan's bullet ended in a sentence that read as a contradiction.

## Remarks

- Raising the minimum version of `pg`, which would make HD's own check redundant for the IP case, is not part of this change.
