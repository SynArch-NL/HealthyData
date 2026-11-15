# package.json declares the packages HD uses

## Summary

Issue [#92](https://github.com/SynArch-NL/HealthyData/issues/92). `package.json` did not match what HD uses:

- `@fastify/swagger` was imported nowhere.
- `@fastify/swagger-ui` was imported nowhere either. It only brought in `@fastify/static`, which `@nestjs/swagger` loads at startup to serve the Swagger UI under `/docs`.
- `n3` was a production dependency that only tests import.
- The SHACL worker imports `grapoi` without HD declaring it; it resolved only because the copy of `shacl-engine` was hoisted.

Now `@fastify/swagger` is gone, `@fastify/static` is declared directly instead of `@fastify/swagger-ui`, `n3` is a development dependency, and `grapoi` is pinned at the version `shacl-engine` resolves, so both share one copy. A test keeps the imports and `package.json` in line.

## Changes included

- **`package.json`:**
  - `@fastify/swagger` and `@fastify/swagger-ui` removed;
  - `@fastify/static` `^6.12.0` added, the version that was already installed and within the range of `@nestjs/platform-fastify` 10 and `@nestjs/swagger` 7;
  - `grapoi` `1.3.0` added, exact like the other packages of the worker;
  - `n3` `1.26.0` moved to `devDependencies`.
- **`package-lock.json`:** 721 → 715 entries. `@fastify/swagger`, `@fastify/swagger-ui`, `json-schema-resolver`, `openapi-types`, `uri-js` and `punycode` are gone; `n3` and `yaml` are marked as development packages. No version changes.
- **`tests/package-dependencies.spec.ts`:** every bare import in `src/` and `scripts/`, including the dynamic imports in the worker source, names a package under `dependencies`; every import in `tests/` names a declared package. A third test checks that the scan sees the worker's imports.
- **`AGENTS.md`:** the convention, and why `lodash` and `@fastify/static` are declared without an import.

## Verification

- `npm ci` (npm 10 on Node 22), `npm run typecheck`, `npm run build` and the full suite against a temporary PostgreSQL 16 pass: 55 files, 494 tests. `tests/auth/openapi-security.spec.ts` serves `/docs` and `/docs/openapi.json`, through `@fastify/static`.
- The new test fails against the `package.json` of `main` (`grapoi`), and with `n3` removed from `devDependencies`.
- `npm audit`: 17 → 16 vulnerable packages; the advisory on `@fastify/swagger-ui` is gone with the package. `npm ls` reports nothing missing, invalid or extraneous.

## Remarks

- `lodash` stays declared without an import. It pins the version `shacl-engine` resolves (4.18.1, past the advisories in 4.17.x).
- `@fastify/static` stays on 6.12.0; [#96](https://github.com/SynArch-NL/HealthyData/issues/96) moves it to 10 with NestJS 11 and Fastify 5. Its `glob` 8 and `inflight` remain deprecated until then.
