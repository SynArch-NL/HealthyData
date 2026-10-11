# DTO validation in tests and in development

## Summary

Vitest and `npm run dev` (tsx) compiled TypeScript with esbuild, which emits no decorator metadata. The global `ValidationPipe` finds the DTO of a route through that metadata (`design:paramtypes`), so it validated no body or query DTO in the tests or in development. Only the `tsc` production build enforced the class-validator rules in `src/api/**/*.contracts.ts`. A DTO regression would therefore only have shown up in production. This was point 5 of the review of pull request #25 (`2026-10-11-larger-page-limit-review-fixes.md`).

Both runners now compile with SWC, which emits decorator metadata like `tsc`:

- Vitest uses `unplugin-swc` in `vitest.config.ts`. The plugin reads `experimentalDecorators` and `emitDecoratorMetadata` from `tsconfig.json` and replaces Vite's esbuild transform.
- `npm run dev` is now `node --watch -r @swc-node/register src/main.ts`. tsx has no option to emit decorator metadata. `node --watch` restarts on a change in any loaded source file, as `tsx watch` did.

The DTO rules now apply in every runner of the app. Production behavior does not change.

Decisions:

- **The request mappers keep their own checks**, such as `resolveLimit`, `resolveCursor` and the semantic filter pairs. They are a cheap second line:
  - `@IsOptional()` lets `null` through, so only the mapper turns `limit: null` into the default page;
  - the mappers stay correct for a caller without the pipe, for example a route whose parameter loses its DTO type;
  - the mapper unit tests cover them without HTTP.
  
  With the pipe active, their messages show only when the pipe is bypassed. The comment in `toSubjectGraphSearchInput` now says this instead of pointing at esbuild.
- **The explicit `@Inject(Token)` convention stays.** No runner of the app needs it any more, but it keeps dependency injection independent of decorator metadata. tsx still runs the scripts, and a token such as `APP_CONFIG` has no class to infer.

## Changes included

- `vitest.config.ts`: the `unplugin-swc` plugin with ES module output.
- `package.json` and `package-lock.json`:
  - `dev` runs `node --watch -r @swc-node/register src/main.ts`;
  - new dev dependencies `unplugin-swc` `^2.0.0`, `@swc-node/register` `^1.12.1` and `@swc/core` `1.16.2`;
  - `@swc/core` is pinned exactly (see Remarks);
  - the lockfile also raises the shared `picomatch` from 4.0.4 to 4.0.7, which `unplugin` 3.4 requires. Vitest and Vite use the same copy. No other installed version changes.
- `src/api/triples/triples.request-mapper.ts`: the comment on the limit check in `toSubjectGraphSearchInput`.
- Tests:
  - `tests/triples-api.e2e-spec.ts`: `rejects invalid DTOs in the global ValidationPipe before a request mapper runs`. The responses can only come from class-validator, because the mapper words the limit error differently and ignores unknown fields:
    - `GET /triples?limit=1001` returns `400 limit must not be greater than 1000`; the mapper would say `limit must be an integer between 1 and 1000`;
    - `GET /triples?graph=default` returns `400 property graph should not exist`;
    - `POST /triples` with an unknown top-level field and an unknown field on `object` returns `400` with both `forbidNonWhitelisted` errors, and stores nothing.
  - `tests/dto-validation-metadata.spec.ts` (no database): walks the controllers of `AppModule` and checks that every whole `@Body()` and `@Query()` parameter resolves to a class with class-validator rules (nine parameters today). It fails when the test transform drops decorator metadata, and when a route types its body or query as an interface.
- `AGENTS.md`: the `dev` command, how decorator metadata drives the `ValidationPipe`, the rule to type body and query parameters as DTO classes, why the mapper checks and `@Inject(Token)` stay, and the `@swc/core` pin.
- `docs/api/api-layer.md`: the DTO validation paragraph.

## Verification

- `npm run typecheck` and `npm run build`. In the build output, `design:paramtypes` of `TriplesController.findTriples` is `[TripleQueryDto]`.
- `npx vitest run` against a new temporary PostgreSQL 16 (`postgres:16-alpine`, removed afterwards):
  - before this change: 28 test files, 210 tests passed;
  - with SWC and before the new tests: the same 210 tests passed unchanged. No existing test relied on DTO validation being skipped, because the DTO messages for cursors, semantic filter pairs and cursor with offset are the same as the mapper messages;
  - with this change: 29 test files, 212 tests passed, none skipped.
- With the SWC plugin removed from `vitest.config.ts`, both new tests fail:
  - the e2e test receives the mapper message `limit must be an integer between 1 and 1000`;
  - the metadata test finds no DTO type for any of the nine parameters.
- `npm run dev`:
  - on Node 24.14 (Windows) against the same database: `GET /triples?limit=1001` and `GET /triples?graph=x` return the class-validator errors;
  - a `POST /triples` passes SHACL validation and is stored;
  - touching `src/app.setup.ts` restarts the server.
- The same `node -r @swc-node/register src/main.ts` in `node:22-bookworm-slim` (Node 22.23, the image of the `Dockerfile`), after `npm ci` from the lockfile with the Linux SWC binding: the same two `400` responses.

## Remarks

- `@swc/core` 1.16.12 and later fail to load on the Windows development machine with `ERR_SWC_NATIVE_CACHE`. Their native addon validates a cache root under `%LOCALAPPDATA%\swc` and rejects it, because the ACL of `%LOCALAPPDATA%` grants full control to an AppContainer capability SID. 1.16.2 (4 September 2026) is the newest release that loads there, so it is pinned exactly.
  - Linux and the Docker image are not affected.
  - Before bumping, check that `node -e "require('@swc/core')"` still loads on Windows.
- `docker compose up` runs `npm run dev`, so that API container now rejects malformed requests the way the production build does. Requests that pass the DTO rules behave as before.
- The HealthyData containers of WebArchi run the build (`node dist/src/main.js`), which always validated DTOs. Nothing changes for them.
- The pipe now runs in the tests, so it is visible there that `@Type(() => Number)` turns `limit: true` in a JSON body into `1` and accepts it. The production build has always done this. The mapper's rejection of booleans only applies when the pipe is bypassed. Making the body limit stricter would change production behavior, so it falls outside this change.
- `npm run seed`, `npm run test:integration` and the smoke script still use tsx. None of them bootstraps the Nest application.
