# NestJS 11 and Fastify 5

## Summary

Issue [#96](https://github.com/SynArch-NL/HealthyData/issues/96). HD ran on NestJS 10.4, whose `@nestjs/platform-fastify` pinned Fastify 4.28.1. Fastify 4 reached end of life on 2025-06-30. `npm audit` reported sixteen vulnerable packages, twelve of them in the API's runtime: `@fastify/middie`, `@fastify/static`, `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-fastify`, `@nestjs/swagger`, `fastify`, `file-type`, `find-my-way`, `js-yaml`, `lodash` (through `@nestjs/swagger`) and `zod`. None was reachable in HD as far as the dependency review found, but no fixes came for those lines. HD now runs on the maintained NestJS 11.2 line, still CommonJS, with Fastify 5.12.

- `npm audit` goes from 16 to 4 vulnerable packages. Left are `vitest`, `tinypool` and `@vitest/mocker` in development ([#93](https://github.com/SynArch-NL/HealthyData/issues/93)), and `zod`, whose advisory HD does not reach ([#94](https://github.com/SynArch-NL/HealthyData/issues/94)).
- `glob` 8 and `inflight` are gone; the lockfile has no deprecated package left and goes from 715 to 698 entries.
- The application code needed one change. Since NestJS 11, an error Fastify raises before HD's handler reaches the exception filter as an `HttpException` with Fastify's message and without its code. The filter therefore no longer logged such a request, so an `onError` hook now writes that line with the code.

## Changes included

- **`package.json`, `package-lock.json`:**
  - `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-fastify` and `@nestjs/testing` 11.2.11;
  - `@nestjs/swagger` 11.4.8;
  - `fastify` 5.12.8, now the same copy the adapter uses;
  - `@fastify/static` 10.1.11;
  - `class-validator` 0.15.1, which NestJS 11 accepts; its one breaking change is in `@IsIBAN`, which HD does not use.
- **`src/common/filters/all-exceptions.filter.ts`:**
  - `logRefusedRequests` registers an `onError` hook that logs a `FastifyError` below 500 as `Refused request <status> on <method> <route>: <code>`, as the filter did. Like NestJS, it counts only a `FastifyError`, so the filter, which still logs any other refused error, never logs the same request twice.
  - A `413` answers `Request body is too large.` also when it arrives as an `HttpException`.
- **`src/app.setup.ts`:** `configureHttpApp` registers the hook next to the filter.
- **`tests/common/all-exceptions.filter.spec.ts`:**
  - the test of a real refused request goes through `configureHttpApp`;
  - a new test sends an unsupported media type, an empty JSON body, invalid JSON and a body above the limit through HTTP, and expects the status, the fixed text and one log line with the code for each.
- **`docs/api/api-layer.md`:** what a refused request logs and answers.

## Verification

- **Install, build and tests:** `npm ci` (npm 10 on Node 22), `npm run typecheck`, `npm run build` and the full suite against a temporary PostgreSQL 16 pass: 55 files, 505 tests. `npm ls` reports nothing missing or invalid.
- **The built application** (`node dist/src/main.js`, with TLS off) starts and answers `200` on `/health`, `/docs`, `/docs/openapi.json`, `/docs/swagger-ui.css` (served by `@fastify/static`) and `/triples`. It refuses an unsupported media type with `415` and logs the line with `FST_ERR_CTP_INVALID_MEDIA_TYPE`.
- **Compared with `main`,** in a temporary worktree with the same probe:
  - Before: a request Fastify refused logged its code; a `415` and an empty JSON body answered `Internal server error`; invalid JSON answered the parser's message without a log line.
  - Without the hook: no line was logged at all.
  - Now: each such request logs its code once, and answers Fastify's fixed text (for example `Unsupported Media Type`, `Body is not valid JSON but content-type is set to 'application/json'`).
  - A malformed URL and an unknown route answer as before.
- **The hook is tested:** without the call in `configureHttpApp`, both tests of a real refused request fail.

## Remarks

- **What clients see change:** the `message` of a `400` or `415` that Fastify raises before HD's handler is now Fastify's fixed text instead of `Internal server error`, or the JSON parser's message for invalid JSON. It never carries text the caller sent. The status codes do not change, and a `413` keeps its message.
- **Invalid JSON is now logged as a refused request** (`FST_ERR_CTP_INVALID_JSON_BODY`). Fastify 5 raises it as its own error, where Fastify 4 left a `SyntaxError` that NestJS turned into a `BadRequestException`.
- **Fastify 5 no longer treats a semicolon in the path as the start of the query string** (`useSemicolonDelimiter` is off by default). A path such as `/triples;x` now answers `404` instead of reaching `/triples`.
- **NestJS 11 calls the shutdown hooks in reverse order of module initialisation,** so a module shuts down before the modules it depends on; the suite, which closes the application after every file, passes.
- **NestJS 12 is published as ESM only.** Moving there is a larger step for HD's CommonJS build and is not part of this change.
