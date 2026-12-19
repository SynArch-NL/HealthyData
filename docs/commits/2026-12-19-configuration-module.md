# Configuration has its own module, and the request context is shared code

## Summary

This is the first part of [#143](https://github.com/SynArch-NL/HealthyData/issues/143).

The configuration had no home. Its token and provider were in the database module, so `src/auth` and `src/infrastructure/tls` imported the database module to read their settings. `DatabaseService` imported the request context from `src/auth`. The schema in `src/validation` imported values from `src/auth` and `src/infrastructure/db`, which imported its type back. `parseEnv` ran twice: in `src/main.ts`, for the HTTP adapter, and in the module's factory.

Now:
- `src/config` holds the configuration: the schema, the clients and their scopes, and a global `ConfigModule` that provides the token;
- the request context is in `src/common`;
- `src/main.ts` parses the environment once and hands the result to `AppModule.forRoot(config)`.

`tests/source-rules.spec.ts` no longer lists the imports between `src/auth` and `src/infrastructure/db`. It now also refuses an import from `src/config` of anything but `src/domain`, and one from `src/common` of anything but `src/config` and `src/domain`.

## Changes included

- **Moved, with every import:**

  | From | To |
  | --- | --- |
  | `src/validation/env.schema.ts` | `src/config/env.schema.ts` |
  | `src/auth/auth.config.ts` | `src/config/auth.config.ts` |
  | `src/infrastructure/db/database.constants.ts` (`APP_CONFIG`) | `src/config/config.constants.ts` |
  | `src/auth/request-context.ts` | `src/common/request-context.ts` |

  `DB_SSL_MODES`, `DbSslMode` and `isPemContent` move from `src/infrastructure/db/pg-ssl-options.ts` to the schema, which uses them.
- **`src/config/config.module.ts` (new):** `ConfigModule.forRoot(config?)`, global. It provides a parsed configuration, or parses `process.env` when it gets none.
- **Modules:**
  - `AppModule` is `AppModule.forRoot(config?)`, a dynamic module, and `src/main.ts` passes its configuration;
  - `DatabaseModule` provides only `DatabaseService`;
  - `AuthModule` and `TlsModule` no longer import it.
- **Tests:**
  - the suites build `AppModule.forRoot()`;
  - those that build only `DatabaseModule` add `ConfigModule.forRoot()`;
  - the walker of the controllers (`scripts/dto-validation-metadata.ts`) follows dynamic modules, their controllers and imports included, and `tests/auth/route-scopes.spec.ts` uses it instead of its own copy;
  - `tests/config-module.spec.ts` (new) checks that a configuration that is passed in is used without parsing the environment again, and that without one the module parses it once. It also checks that `parseEnv` is called only in `src/main.ts` and in the module, and that `src/main.ts` hands its result to `AppModule.forRoot(config)`: no test starts `src/main.ts`;
  - `tests/source-rules.spec.ts` has samples for the two new rules of the layers.
- **Documents:**
  - AGENTS.md: the rule of the layers, `src/config` and `src/common` in "Layers";
  - the README: the source tree, with `src/common`, `src/config` and `src/infrastructure/files`;
  - the paths in ADR 0011, the standing decisions and the code list of phase 3 of the authentication plan;
  - `docs/api/api-layer.md`, "Modules And Routing": `ConfigModule`.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 1,682 tests passed, 104 files.
- `npm run check:mutations`: 14 of 14 mutations rejected.
- Review: two reviewers, for correctness and tests, and for security and documentation, and a third agent that tried to refute each finding. No P0, P1 or P2 finding survived, and nothing was found on security. Six P3 findings and nits did, and this pull request fixes them:
  - nothing tested that `src/main.ts` hands its configuration to the module: with `AppModule.forRoot()` in its place, every test passed;
  - the two new rules of the layers had no sample, so a broken pattern would have passed;
  - the walker did not follow the controllers of a dynamic module;
  - the documents: the code list of phase 3 of the authentication plan, "Modules And Routing", and the readers and files of `src/common` in AGENTS.md.

  Each new test fails when its subject is broken.

## Merge of `main` after #254

`main` was merged into this branch after #254 (#248, ADR 0012: validation in a child process) was merged. One conflict: both branches change the imports at the top of `src/validation/shacl/core-validation.service.ts`. #254 replaces the import of `node:worker_threads` with one of `node:child_process`, and this branch takes `APP_CONFIG` from `src/config/config.constants.ts`. The resolution keeps both changes. Git took this branch's import of `AppConfig` from `src/config/env.schema.ts`, two lines below, without a conflict. A file that #254 adds, `tests/validation/worker-process.spec.ts`, imported `parseEnv` from `src/validation/env.schema.ts`, which this branch moves; it imports it from `src/config/env.schema.ts` now. Git merged the other files that both branches change without a conflict: `AGENTS.md`, `README.md`, `docs/api/api-layer.md`, and the tests `tests/validation/report-contract.spec.ts` and `tests/validation/worker-recovery.spec.ts`, where this branch changes the import of `parseEnv` and #254 the tests of the child process. After the merge, the full check ran again: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` (1,695 tests in 105 files) and `npm run check:mutations` (14 of 14 mutations rejected). A review of the merge redid the three-way merge file by file and compared it with the result: nothing of either side was lost or doubled, no code of #254 calls `parseEnv` or reads a path that this branch moves, and the documents of #254 name none. It corrected the list of files above.

## Remarks

- The rest of #143 follows in its own pull requests:
  - the domain without Nest and infrastructure;
  - the `DELETE` and the lock in the repository, with a commit that reads the dataset once;
  - `TripleTransactionDto` in a contracts file.
- `src/auth/client-credentials.ts` and the other auth files still import `src/config/auth.config.ts` for the scopes. The scopes are part of the configuration of a client, so they stay there.
