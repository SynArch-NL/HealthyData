# Database roles: onedb_api for HD, onedb_owner for the schema (phase 2)

## Summary

Phase 2 of the authentication plan, HD's side. Until now HD connected to PostgreSQL as `onedb`, the image's bootstrap superuser, which owns every table. HD now connects as `onedb_api`, a role that reads and writes rows and nothing else. The schema file is applied by `onedb_owner`, which owns the database and its objects but cannot create roles or databases. Both log in with a client certificate whose CN is the role; neither has a password. The bootstrap superuser is left for the init scripts and administration over the local socket, and gets no `pg_hba` line over TCP. HD's code does not change: it already does DML only. The consumers switch their stacks in their own repositories (W6, S6); for them nothing changes until they set `DB_USER=onedb_api`.

## Changes included

- **Roles** (`sql/OneDB Owner Role.sql`, `sql/OneDB API Role.sql`, new, idempotent, run as the superuser in this order):
  - `onedb_owner` is created when missing and gets the database (`ALTER DATABASE … OWNER`), and through it the public schema (owned by `pg_database_owner` since PostgreSQL 15). It also gets every table, view, sequence and function of the public schema that another role owns. A sequence owned by a column follows its table. `REASSIGN OWNED BY` is not used, because the bootstrap superuser also owns the system catalogs.
  - `onedb_api` gets `CONNECT`, `USAGE` on the schema, `SELECT, INSERT, UPDATE, DELETE` on every table and `USAGE, SELECT` on every sequence, but not writing `dataTypes`. Default privileges give it the same on tables and sequences that `onedb_owner` creates later.
  - Both roles are `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, without a password.
- **Init** (`docker/postgres/initdb/20-onedb-roles.sh`, new): runs both files after the schema (`10-…`) and before `pg_hba.conf` (`30-…`), on a new volume.
- **`docker-compose.yml`**:
  - `postgres`: `POSTGRES_PASSWORD` comes from `.env` (`${POSTGRES_PASSWORD:?…}`; `change-me` is gone). `pg_hba` has a line for `onedb_api` and one for `onedb_owner` (`ADMIN_HOST_CIDR`, the `net-db` subnet), both `cert`. `PG_HBA_DATABASE` is `onedb` only.
  - `api`: `DB_USER=onedb_api`, and it waits for the schema step to complete. `api-db-cert` issues `CERT_SUBJECT=onedb_api`, `CERT_SANS=onedb-api.hd-dev.test`.
  - `schema` and `schema-cert` (new, the migration host group): the `postgres` image's `psql` applies `sql/OneDB Postgres.sql` as `onedb_owner` with `verify-full` and the certificate of `schema-cert` (CN `onedb_owner`, SAN `onedb-owner.hd-dev.test`) on every `up`, then exits. Volume `schema_certs`.
  - CA policy: the CNs `onedb_api` and `onedb_owner` and their SANs replace `onedb` and `onedb.hd-dev.test`.
- **Seed** (`sql/fixtures/10-minimal-datatype-catalog.sql`, removed): it wrote the datatype catalog, which the schema file fills itself and `onedb_api` may only read. The remaining fixtures run as `onedb_api`.
- **Smoke test** (`scripts/smoke-db-tls.ts`): HD's role is no superuser and cannot create or truncate a table, and HD's certificate logs in neither as the owner role nor as the bootstrap superuser (`HD_DB_OWNER_ROLE`, `HD_DB_BOOTSTRAP_ROLE`).
- **Tests** (`tests/onedb-roles.e2e-spec.ts`, new), as the bootstrap superuser of the test database with `SET ROLE`:
  - the role files applied twice, with the roles' attributes, the database's owner and the owner of every table and sequence;
  - `onedb_api` reads, inserts, updates and deletes rows, takes the validation lock and runs every seed fixture, but cannot write `dataTypes`, create a table or schema, alter, truncate or drop a table, or create a role (SQLSTATE 42501);
  - `onedb_owner` applies the schema file again, and a table it adds is `onedb_api`'s to write but not to drop;
  - `onedb_owner` cannot create roles.
- **CI** (`.github/workflows/ci.yml`): `POSTGRES_PASSWORD` for the TLS smoke stack.
- **Documentation**: `.env.example` (`POSTGRES_PASSWORD`), `README.md` (the stack's services and roles, the integration tests against a disposable PostgreSQL instead of inside the stack, the fixtures), `docs/operations/pki.md` ("Database roles", moving an existing volume, the database host, the policy lists), `docs/api/api-layer.md` (the database connection), `AGENTS.md` (DML only at runtime), and `docs/architecture/authentication-implementation-plan.md` (phase 2 as built in HD, and what HD expects of a consumer).

## Verification

- On a disposable PostgreSQL 16, as the bootstrap superuser:
  - the schema and both role files, twice: no error, and the database and all 41 tables and sequences owned by `onedb_owner`;
  - as `onedb_api`: rows yes; writing `dataTypes`, `CREATE TABLE`/`SCHEMA`, `ALTER`, `TRUNCATE` and `DROP` refused;
  - as `onedb_owner`: the schema file applied again.
- `npm run typecheck`; `npx vitest run tests` against a disposable PostgreSQL 16: 50 files, 445 tests pass, `tests/onedb-roles.e2e-spec.ts` and `tests/seed-fixtures.e2e-spec.ts` included.
- A disposable copy of the stack from this branch (its own project name, `net-db` on `10.231.7.0/24`):
  - all services healthy; the schema step exited 0 and again when run a second time; the seed ran as `onedb_api` (2 fixture scripts);
  - `pg_stat_ssl` shows HD as `onedb_api` with `/CN=onedb_api`;
  - `npm run smoke:tls` passes, client certificates, CA policy and database renewal under load (2,449 requests, 0 failed) included, as do the new checks: `onedb_api is no superuser`, `cannot create a table (42501)`, `cannot truncate Triples (42501)`, `HD's certificate does not log in as onedb_owner (certificate authentication failed …)`, `… as onedb (no pg_hba.conf entry …)`.

## Follow-up from the consumers' W6 and S6 work

- `docker-compose.yml`: PostgreSQL is healthy only once it listens on TCP (`SHOW listen_addresses` not empty). During the init scripts the image's temporary server listens on the socket only, so `pg_isready` passed there while the schema step, which connects over TCP, failed.
- `sql/OneDB Owner Role.sql`: enums, domains, ranges, their multiranges (which do not follow their range in PostgreSQL 16) and composite types created on their own are handed over too, should a schema version add one; `tests/onedb-roles.e2e-spec.ts` checks it with one of each.
- `docs/operations/pki.md`: a copy of `pg_hba.conf` and a look at `pg_hba_file_rules` before the reload, the role files over stdin for a PostgreSQL without HD's `sql/` mounted, the recipe to remove the roles again, the superuser's password from the secret without a prompt (`\getenv` and `ALTER ROLE … PASSWORD :'pw'`), and `ANALYZE` restricted to the public schema when run as `onedb_owner`.
- Verification: `npx vitest run tests` against a disposable PostgreSQL 16, 50 files, 446 tests pass.

## Remarks

- An existing development volume has no roles and the old `pg_hba.conf`; `docs/operations/pki.md` ("Database roles") gives the one-time steps (roles by the superuser over the socket, `pg_hba.conf` rewritten and reloaded, then `docker compose up -d --build`) and the way back. `POSTGRES_PASSWORD` must be set in `.env` before the next `up`, also on an existing volume.
- The bootstrap superuser keeps its name `onedb`, which is also the name in the consumers' existing volumes.
- The consumers' stacks (W6, S6) are unaffected until they switch. They need the role files run once on their preview volumes, the new certificates (CA policy, a fresh issue of the changed sidecars), their schema services as `onedb_owner`, the `pg_hba` lines and `DB_USER=onedb_api`.
