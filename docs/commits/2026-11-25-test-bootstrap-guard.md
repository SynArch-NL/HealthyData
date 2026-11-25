# The test bootstrap empties only a disposable database, and there is one test command

## Summary

Issue [#137](https://github.com/SynArch-NL/HealthyData/issues/137). `tests/setup.ts` loaded `.env`, whose `DB_*` values won over the bootstrap's defaults. The suites then emptied, altered and re-owned whatever database `DB_NAME` named. Following the README from the top meant creating `.env` from `.env.example` (`DB_NAME=onedb`), then running the tests, which emptied the development database. Four scripts ran the same tests with two sets of defaults, and the README contradicted itself about where the suites run.

Now the tests do not load `.env`. A guard in the bootstrap refuses every database but the test default unless `TEST_DB_DISPOSABLE` names it, and `npm test` is the only test command.

## Changes included

- **Test database guard (`tests/onedb-test-db.ts`).**
  - `assertDisposableTestDatabase(name)` allows `onedb_schema_test_codex` (`ONEDB_TEST_DATABASE`, the default of `configureOneDbTestEnv`). It allows another database only when `TEST_DB_DISPOSABLE` names exactly that database.
  - The opt-in names one database rather than switching the guard off: a value left in a shell must not open every other database.
  - The refusal names the guard, the database, the default and the exact opt-in.
  - The guard runs in `ensureOneDbTestDatabase()`, before the first connection; every suite that needs PostgreSQL calls this in its `beforeAll`.
  - It runs again on the connection itself (`assertDisposableTestConnection`, which reads `current_database()`) before `ensureOneDbTestSchema()` applies the schema and before `resetOneDbTestData()` truncates. So a destructive helper checks the database it actually writes to, not only the variable.
  - `tests/onedb-roles.e2e-spec.ts` opens a connection of its own, which creates roles and hands the database to `onedb_owner`; it checks that connection the same way. The other destructive statements (the `DROP TABLE` of `tests/schema-term-kind-split.e2e-spec.ts`, the `ALTER TABLE` of `tests/onedb-schema.e2e-spec.ts`) run through a `DatabaseService` after the bootstrap's checks.
  - The exported names and signatures of the helper are unchanged.
- **`.env`: the tests do not load it.**
  - `tests/setup.ts` no longer imports `dotenv/config`. `.env` holds the settings of `npm run dev`, which the suites must not inherit: not its database, and not stale variables such as `TRIPLE_MUTATION_TOKEN`.
  - `DB_*` now come from the shell or from the defaults. CI has no `.env`, and its variables already match the defaults, so CI behaves as before.
  - The guard alone would also have made `.env` harmless. Without `.env`, a developer who follows the README gets the defaults instead of a refusal.
- **One test command.**
  - `npm test` (`vitest run`) stays. `test:e2e`, `test:watch` and `test:integration` are removed, with `scripts/run-integration-tests.ts`, which used other defaults (`onedb`/`change-me`) than the bootstrap and wrongly said the suites run inside the Docker stack.
  - The CI test step runs `npm test` instead of `npx vitest run tests`; both include the same files.
  - `npx vitest` remains for watch mode, and `npx vitest run <file>` for one file.
- **`tests/test-database-guard.spec.ts`** (new, no database needed) covers:
  - the default with and without the opt-in;
  - the refusal message;
  - an opt-in for another name, `true`, a different case, and an empty name;
  - that `ensureOneDbTestDatabase()` refuses before it connects (to a port nothing listens on);
  - that `resetOneDbTestData()` and `ensureOneDbTestSchema()` refuse a connection on another database whatever `DB_NAME` says, and send no `TRUNCATE` or schema statement.
- **README.**
  - "Development" has a way to get a database for `npm run dev` outside the Docker stack: a PostgreSQL container matching `.env.example`, then the schema file through `psql` and `npm run seed`.
  - It shows the one test command against a disposable container, with what the tests need: a PostgreSQL whose contents may be lost, a superuser, and the `openssl` command. It also says why the tests do not run inside the stack.
  - Step 4 of "Quick generic API flow", which held the same commands, is removed.
  - "Test bootstrap" describes the guard and no longer says that the suites run inside the Docker stack with `verify-full`; it says that `DB_SSL_*` apply to the bootstrap's connection as to HD.
  - The CI paragraph names `npm test`.
- **AGENTS.md**, "Commands" and "Tests and the database":
  - one test command with its requirements;
  - the guard, and `assertDisposableTestConnection` for a suite with a connection of its own;
  - that `TEST_DB_DISPOSABLE` is a test variable and therefore not in `env.schema.ts` or `.env.example`;
  - the four spec files that need `openssl`.
- **`tests/auth/test-client.helper.ts`:** its comment says "the environment" instead of `.env`.

## Verification

- `npm run typecheck` passes.
- `npm test` against a disposable PostgreSQL 16, with only `DB_PORT` set in the shell (the other variables are the defaults): 70 files, 739 tests pass.
  - Part of that run had a `.env` in the working tree with `DB_NAME=onedb` and the port of another database; the suites did not pick it up.
- **Development database steps of the README,** followed against a fresh `postgres:16-alpine` container (on another host port):
  - `pg_isready` loop, schema through `psql`, `npm run seed`: 8 triples;
  - `npm run dev` with a `.env` from `.env.example` answered `/health` with `database.status: ok` and returned the seeded subject for `GET /triples` with the development client's bearer.
- **With that `.env` in place:**
  - `tests/triples-api.e2e-spec.ts` and `tests/onedb-roles.e2e-spec.ts` passed against the test database (35 tests).
  - With `DB_NAME=onedb` pointing at the development database and no opt-in, those two plus `tests/schema-term-kind-split.e2e-spec.ts` and `tests/onedb-schema.e2e-spec.ts` stopped in `beforeAll` with the guard's message (4 files failed, 40 tests skipped).
  - The development database kept its 8 triples, 14 values and its owner, and no role or test database was created on it.
- **The opt-in:** with `DB_NAME=onedb_scratch TEST_DB_DISPOSABLE=onedb_scratch` the same two suites pass; with `TEST_DB_DISPOSABLE` naming another database the guard refuses.
- **Mutation checks:** removing each of the three guard calls (in `ensureOneDbTestDatabase`, `ensureOneDbTestSchema` and `resetOneDbTestData`) makes a test of `tests/test-database-guard.spec.ts` fail.
- Own review, one reviewer for correctness and edge cases and one for tests and documentation, each finding then checked by a separate refuter. Three findings were confirmed and fixed:
  - `tests/schema-term-kind-split.e2e-spec.ts` applied the schema in `afterAll` also when the guard had refused the connection in `beforeAll`. It now does so only once its `beforeAll` has passed, as `tests/onedb-schema.e2e-spec.ts` does. The route there was a `DB_NAME` with surrounding spaces: the first check judged the raw name while the app connects to the trimmed one. `ensureOneDbTestDatabase` now judges the trimmed name, and a test covers it.
  - A guard weakened to prefix matching passed every test; a refused name with the default as prefix covers it.
  - This note did not yet name the review.

## Remarks

- CI needs no change beyond its test command: its `DB_NAME` is the default, so the guard lets it through.
- The past commit notes that name `npm run test:integration` or `npm run test:e2e` record what ran at the time and are left as they are. The same goes for the sentence of `docs/architecture/authentication-implementation-plan.md` saying that the tests no longer run inside the stack.
