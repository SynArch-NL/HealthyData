# Patch updates within the declared ranges

## Summary

Issue [#90](https://github.com/SynArch-NL/HealthyData/issues/90). `package-lock.json` held back fixes that the ranges in `package.json` already allow. This change updates them in the lockfile only; `package.json` is unchanged.

- `npm audit` goes from 25 to 18 advisories. `brace-expansion`, `fast-uri`, `proxy-addr`, `nanoid`, `postcss`, `source-map-js` and `vite` are gone, and so is the advisory on Vitest's UI server.
- `componentsjs` 6.5.0 moves to `rdf-parse` 5. That drops Comunica 4.x and the deprecated `sparqljs` from the tree, which goes from 804 to 748 entries.
- The only deprecated packages left are `glob` 8 and `inflight`, which come through `@fastify/static` 6 ([#96](https://github.com/SynArch-NL/HealthyData/issues/96)).

## Changes included

`package-lock.json` only:

- **Runtime of the API:**
  - `pg` 8.20.0 → 8.23.1, with `pg-pool` 3.14.0, `pg-protocol` 1.16.1 and `pg-connection-string` 2.14.1;
  - `class-validator` 0.14.1 → 0.14.4;
  - `proxy-addr` 2.0.8;
  - `fast-uri` 2.4.8, and 3.1.9 under `ajv`;
  - `brace-expansion` 2.1.8.
- **Installed under `shacl-engine` but not loaded** (its SPARQL extension, which HD does not use):
  - `componentsjs` 6.5.0, with `rdf-parse` 5.0.0 and the parsers under it;
  - `sparqljs`, `sparqlalgebrajs` and the Comunica 4.5 packages are gone;
  - `undici` 8.12.4 comes in through `@comunica/actor-http-fetch`.
- **Development and tests:**
  - `vitest` 3.2.7, `vite` 7.3.8, `postcss` 8.5.33, `nanoid` 3.3.20 and `source-map-js` 1.2.2;
  - `tsx` 4.23.15, with its own `esbuild` 0.28.2;
  - `@types/pg` 8.23.1.

## Verification

- **Install, build and tests:** the lockfile was generated with npm 10 on Node 22, as CI installs it. `npm ci` from the new lockfile, `npm run typecheck`, `npm run build` and the full suite against a temporary PostgreSQL 16 pass: 54 files, 491 tests.
- **`npm audit`:** 18 advisories, none of them in `brace-expansion`, `fast-uri`, `proxy-addr`, `nanoid`, `postcss`, `source-map-js` or `vite`.
- **The SHACL worker** still loads the same CommonJS packages during a validation (`lodash`, `rdf-data-factory`, `rdf-literal`) and no Comunica module.
- **Changelogs of the runtime updates:**
  - `pg` 8.21 to 8.23 add the handling of SCRAM error responses, plus options that are off by default: `scramMaxIterations`, `sslnegotiation=direct` and query pipelining.
  - `class-validator` 0.14.2 makes `forbidUnknownValues` default to `true` also when `validate` gets no options. Nest's `ValidationPipe` always passes options, and HD calls `validate` nowhere else.
  - `class-validator` 0.14.3 and 0.14.4 only raise `validator`, which the lockfile already had at 13.15.35.

## Remarks

- **Left out on purpose:**
  - the downgrades that `npm audit fix` proposes: `@nestjs/common` to 10.4.15 next to `@nestjs/core` 10.4.22 (which removes `file-type`), and `esbuild` to 0.27.2;
  - `rdf-validation`, which stays at 0.1.1 until [#89](https://github.com/SynArch-NL/HealthyData/issues/89): 0.1.2 alone has a new size limit for `xsd:string`.
- **The remaining advisories** are in NestJS 10 and Fastify 4 ([#96](https://github.com/SynArch-NL/HealthyData/issues/96)), Vitest 3 ([#93](https://github.com/SynArch-NL/HealthyData/issues/93)) and `zod` 3 ([#94](https://github.com/SynArch-NL/HealthyData/issues/94)).
