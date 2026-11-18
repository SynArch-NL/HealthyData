# NestJS 11 and Fastify 5

## Summary

Issue [#96](https://github.com/SynArch-NL/HealthyData/issues/96). HD ran on NestJS 10.4, whose `@nestjs/platform-fastify` pinned Fastify 4.28.1. Fastify 4 reached end of life on 2025-06-30. `npm audit` reported sixteen vulnerable packages, twelve of them in the API's runtime: `@fastify/middie`, `@fastify/static`, `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-fastify`, `@nestjs/swagger`, `fastify`, `file-type`, `find-my-way`, `js-yaml`, `lodash` (through `@nestjs/swagger`) and `zod`. None was reachable in HD as far as the dependency review found, but no fixes came for those lines. HD now runs on the maintained NestJS 11.2 line, still CommonJS, with Fastify 5.12.

- `npm audit` goes from 16 to 4 vulnerable packages. Left are `vitest`, `tinypool` and `@vitest/mocker` in development ([#93](https://github.com/SynArch-NL/HealthyData/issues/93)), and `zod`, whose advisory HD does not reach ([#94](https://github.com/SynArch-NL/HealthyData/issues/94)).
- `glob` 8 and `inflight` are gone; the lockfile has no deprecated package left and goes from 715 to 698 entries.
- Three adaptations were needed:
  - **Refused requests are logged again.** Since NestJS 11, an error Fastify raises before HD's handler reaches the exception filter as an `HttpException` with Fastify's message and without its code, so the filter no longer logged such a request. An `onError` hook now writes that line with the code.
  - **The authentication hook runs again for long route parameters.** Fastify 5's router answers a route parameter longer than 100 characters with its own `414`, before any hook. Without a change, a request without credentials would no longer get its `401`.
  - **No install telemetry.** `@nestjs/swagger` 11 brings in `@scarf/scarf` through `swagger-ui-dist`, which reports every install to scarf.sh unless the project opts out.

## Changes included

- **`package.json`, `package-lock.json`:**
  - `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-fastify` and `@nestjs/testing` 11.2.11;
  - `@nestjs/swagger` 11.4.8;
  - `fastify` 5.12.8, now the same copy the adapter uses;
  - `@fastify/static` 10.1.11;
  - `class-validator` 0.15.1, which NestJS 11 accepts; its one breaking change is in `@IsIBAN`, which HD does not use;
  - `"scarfSettings": { "enabled": false }`, which `@scarf/scarf` reads before it reports an install.
- **`src/http-adapter.ts`:** `routerOptions.maxParamLength` of 16 KiB. That is longer than any request line Node accepts with its default header limit, so the router matches the route and the authentication hook answers. HD has no regex parameters, so the limit costs nothing.
- **`src/common/filters/all-exceptions.filter.ts`:**
  - `logRefusedRequests` registers an `onError` hook that logs a `FastifyError` below 500 as `Refused request <status> on <method> <route>: <code>`, as the filter did. Like NestJS, it counts only a `FastifyError`, so the filter, which still logs any other refused error, never logs the same request twice.
  - A `413` answers `Request body is too large.` also when it arrives as an `HttpException`.
- **`src/app.setup.ts`:** `configureHttpApp` registers the hook next to the filter.
- **`tests/common/all-exceptions.filter.spec.ts`:**
  - the test of a real refused request goes through `configureHttpApp`;
  - a new test sends an unsupported media type, an empty JSON body, invalid JSON and a body above the limit through the application's request pipeline (`app.inject`), and expects the status, the fixed text and one log line with the code for each;
  - the test of the fallback for a refused error that is not a `FastifyError` is named after it (likewise in `tests/http-body-limit.spec.ts`).
- **`tests/auth/pre-parsing-authentication.spec.ts`:** with HD's adapter, a route parameter of 4,096 characters answers `401` without credentials and reaches the handler with them.
- **`docs/api/api-layer.md`:**
  - what a refused request logs and answers;
  - the `400` and `415` rows: an empty or invalid JSON body, an array, string, number or boolean where an object is expected (`{}` and `null` on `POST /triples` still answer `500`, #68), and the media types HD parses, compared exactly.

## Verification

- **Install, build and tests:** `npm ci` (npm 10 on Node 22), `npm run typecheck`, `npm run build` and the full suite against a temporary PostgreSQL 16 pass: 55 files, 506 tests. `npm ls` reports nothing missing or invalid.
- **CI:** the TLS smoke test of the Docker stack, with optional and required client certificates and a forced renewal, passes, as do typecheck, build and the tests.
- **The built application** (`node dist/src/main.js`, with TLS off) starts and answers `200` on `/health`, `/docs`, `/docs/openapi.json`, `/docs/swagger-ui.css` (served by `@fastify/static`) and `/triples`. It refuses an unsupported media type with `415` and logs the line with `FST_ERR_CTP_INVALID_MEDIA_TYPE`.
- **Compared with `main`,** with the same probe on both:
  - Before: a request Fastify refused logged its code; a `415` and an empty JSON body answered `Internal server error`; invalid JSON answered the parser's message without a log line.
  - Without the hook: no line was logged at all.
  - Now: each such request logs its code once, and answers Fastify's fixed text (for example `Unsupported Media Type`, `Body is not valid JSON but content-type is set to 'application/json'`).
  - A malformed URL and an unknown route answer as before.
- **The adaptations are tested:** without the call in `configureHttpApp`, both tests of a real refused request fail; without `maxParamLength`, the long parameter answers `414`.
- **Own review** (correctness and edge cases; security and supply chain; tests and documentation; then a reviewer who tried to refute each finding). No P0–P2. Without credentials, nearly 400 method/URL combinations and 26 raw request targets answer `401` and never reach the database. Client certificates, the certificate swap and `/docs` behave as on `main`. Found and fixed here:
  - the `414` for long route parameters;
  - the install telemetry;
  - an incomplete list of what clients see change;
  - the TLS smoke test missing from this note;
  - two test names.

  An unmatched route is logged with its query string; that is not new and is [#104](https://github.com/SynArch-NL/HealthyData/issues/104).
- **External review:** the `400` row first promised a `400` for every JSON body that is not an object, while `null` (and `{}`) on `POST /triples` still answer `500`; the row now names the bodies that answer `400` and refers to #68 for the others.

## Remarks

- **What clients see change,** measured against `main`. No client of HD that sends `application/json` with object bodies is affected.
  - The `message` of a `400` or `415` that Fastify raises before HD's handler is now Fastify's fixed text, not `Internal server error` or the JSON parser's message. It never carries text the caller sent. A `413` keeps its message.
  - Fastify 5 compares the media type exactly: `application/json-patch+json` or `application/jsonx` answer `415`, where Fastify 4 parsed them as JSON, and `text/plainx` answers `415` instead of `500`.
  - A body that is JSON but not an object (`[]`, `"x"`, `1`), or `text/plain` on a JSON route, answers `400 Validation failed (object is expected)` instead of `500`. `{}` and `null` on `POST /triples` still answer `500` ([#68](https://github.com/SynArch-NL/HealthyData/issues/68), which this change refers to without completing).
  - `DELETE` with `Content-Type: application/json` and an empty body answers `400` instead of `404`; HD has no `DELETE` route.
  - NestJS 11's `ValidationPipe` removes an own `prototype` key from a body, which main refused with `400`. A `__proto__` key still answers `400`, now with `Body is not valid JSON…`.
  - A route parameter of more than 100 characters now reaches the handler with valid credentials. For a triple id that is a `500` until [#67](https://github.com/SynArch-NL/HealthyData/issues/67), as an id of 20 to 100 digits already is; on `main` it answered `404`.
- **Invalid JSON is now logged as a refused request** (`FST_ERR_CTP_INVALID_JSON_BODY`). Fastify 5 raises it as its own error, where Fastify 4 left a `SyntaxError` that NestJS turned into a `BadRequestException`.
- **Fastify 5 no longer treats a semicolon in the path as the start of the query string** (`useSemicolonDelimiter` is off by default). A path such as `/triples;x` no longer reaches `/triples`.
- **NestJS 11 calls the shutdown hooks in reverse order of module initialisation,** so a module shuts down before the modules it depends on; the global `DatabaseModule` closes last. The suite, which closes the application after every file, passes.
- **`@scarf/scarf` reported this branch's first installs before the opt-out was added.** It sends the platform, the Node version, package names and a hash of the root package name.
- **NestJS 12 is published as ESM only.** Moving there is a larger step for HD's CommonJS build and is not part of this change.
