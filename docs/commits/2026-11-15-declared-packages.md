# package.json declares the packages HD uses

## Summary

Issue [#92](https://github.com/SynArch-NL/HealthyData/issues/92). `package.json` did not match what HD uses:

- `@fastify/swagger` was imported nowhere.
- `@fastify/swagger-ui` was imported nowhere either. It only brought in `@fastify/static`, which `@nestjs/swagger` loads at startup to serve the Swagger UI under `/docs`.
- `n3` was a production dependency that only tests import.
- The SHACL worker imports `grapoi` without HD declaring it; it resolved only because the copy of `shacl-engine` was hoisted.

Now `@fastify/swagger` is gone, `@fastify/static` is declared directly instead of `@fastify/swagger-ui`, `n3` is a development dependency, and `grapoi` is pinned at the version `shacl-engine` resolves, so both share one copy. A test keeps the imports and `package.json` in line in both directions.

## Changes included

- **`package.json`:**
  - `@fastify/swagger` and `@fastify/swagger-ui` removed;
  - `@fastify/static` `^6.12.0` added, the version that was already installed and within the range of `@nestjs/platform-fastify` 10 and `@nestjs/swagger` 7;
  - `grapoi` `1.3.0` added, exact like the other packages of the worker;
  - `n3` `1.26.0` moved to `devDependencies`.
- **`package-lock.json`:** 721 → 715 entries. `@fastify/swagger`, `@fastify/swagger-ui`, `json-schema-resolver`, `openapi-types`, `uri-js` and `punycode` are gone; `n3` and `yaml` are marked as development packages. No version changes.
- **`tests/package-dependencies.spec.ts`:**
  - every bare import in `src/`, including the dynamic imports in the worker source, names a package under `dependencies`;
  - every import in `scripts/` and `tests/` names a declared package. The scripts run through tsx, a development dependency, and `scripts/run-integration-tests.ts` starts Vitest;
  - the production dependencies that `src/` does not import are exactly `@fastify/static` and `lodash`;
  - the scan sees the worker's imports, also through `require.resolve`;
  - `shacl-engine` resolves the root copies of `grapoi` and `lodash`, so the pinned versions are the ones it uses.
- **`tests/auth/openapi-security.spec.ts`:** `GET /docs/swagger-ui.css` returns the stylesheet, which `@fastify/static` serves.
- **`AGENTS.md`:** the convention, why `lodash` and `@fastify/static` are declared without an import, and what the test checks.

## Verification

- `npm ci` (npm 10 on Node 22), `npm run typecheck`, `npm run build` and the full suite against a temporary PostgreSQL 16 pass. `/docs` and `/docs/openapi.json` are routes that `SwaggerModule` registers itself; the app starts only when `@fastify/static` loads, and the new assertion fetches an asset that it serves.
- **The new test catches each problem this change fixes.** It fails against the `package.json` of `main` (`grapoi` undeclared, and `@fastify/swagger`, `@fastify/swagger-ui` and `n3` as production dependencies without an import), with `n3` removed from or moved back to `dependencies`, with `@fastify/swagger` added again, with `@fastify/static` removed, and with a nested copy of `grapoi` under `shacl-engine`.
- `npm audit`: 17 → 16 vulnerable packages; the advisory on `@fastify/swagger-ui` is gone with the package. `npm ls` reports nothing missing, invalid or extraneous.

- **Own review** (correctness and edge cases; security and supply chain; tests and documentation; then a reviewer who tried to refute each finding): four findings, all P3, none refuted, all fixed here:
  - the note said `/docs` was served through `@fastify/static`;
  - the test checked only for undeclared imports;
  - its scan missed `require.resolve`, behind which `scripts/` already imported a development dependency; the rule for `scripts/` in issue #92 was narrowed accordingly;
  - nothing checked that `grapoi` and `lodash` stay one copy with `shacl-engine`.
  Security found nothing. An install without development dependencies starts the app, serves `/docs` and runs the worker.

## Remarks

- `lodash` stays declared without an import. It pins the version `shacl-engine` resolves (4.18.1, past the advisories in 4.17.x).
- `@fastify/static` stays on 6.12.0; [#96](https://github.com/SynArch-NL/HealthyData/issues/96) moves it to 10 with NestJS 11 and Fastify 5. Its `glob` 8 and `inflight` remain deprecated until then.
