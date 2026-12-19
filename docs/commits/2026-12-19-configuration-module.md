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
  - the walker of the controllers (`scripts/dto-validation-metadata.ts`) follows dynamic modules, and `tests/auth/route-scopes.spec.ts` uses it instead of its own copy;
  - `tests/config-module.spec.ts` (new) checks that a configuration that is passed in is used without parsing the environment again, and that without one the module parses it once.
- **Documents:**
  - AGENTS.md: the rule of the layers, `src/config` and `src/common` in "Layers";
  - the README: the source tree, with `src/common`, `src/config` and `src/infrastructure/files`;
  - the paths in ADR 0011 and the standing decisions.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 1,682 tests passed, 104 files.
- `npm run check:mutations`: 14 of 14 mutations rejected.
- Review: the independent review of the pull request; its outcome follows with the commit of its fixes.

## Remarks

- The rest of #143 follows in its own pull requests:
  - the domain without Nest and infrastructure;
  - the `DELETE` and the lock in the repository, with a commit that reads the dataset once;
  - `TripleTransactionDto` in a contracts file.
- `src/auth/client-credentials.ts` and the other auth files still import `src/config/auth.config.ts` for the scopes. The scopes are part of the configuration of a client, so they stay there.
