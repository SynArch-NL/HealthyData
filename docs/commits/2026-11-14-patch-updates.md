# Patch updates within the declared ranges

## Summary

Issue [#90](https://github.com/SynArch-NL/HealthyData/issues/90). `package-lock.json` held back fixes that the ranges in `package.json` already allow. This change updates them in the lockfile only; `package.json` is unchanged.

- `npm audit` goes from 25 to 17 vulnerable packages, and from 72 to 36 distinct advisories. `brace-expansion`, `fast-uri`, `proxy-addr`, `nanoid`, `postcss`, `source-map-js`, `vite` and `esbuild` are gone, and so is the advisory on Vitest's UI server.
- `componentsjs` 6.5.0 moves to `rdf-parse` 5. That drops Comunica 4.x and the deprecated `sparqljs` from the tree, which goes from 804 to 721 entries.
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
  - `tsx` 4.23.15;
  - `esbuild` 0.27.7 → 0.28.2, which Vite 7.3.8 allows and tsx 4.23.15 requires, so one copy serves both;
  - `@types/pg` 8.23.1.

## Verification

- **Install, build and tests:** the lockfile was generated with npm 10 on Node 22, as CI installs it. `npm ci` from the new lockfile, `npm run typecheck`, `npm run build` and the full suite against a temporary PostgreSQL 16 pass: 54 files, 491 tests, before and after the update of `esbuild`. `npx tsx` runs with `esbuild` 0.28.2.
- **`npm audit`:** 17 vulnerable packages with 36 distinct advisories, none of them in `brace-expansion`, `fast-uri`, `proxy-addr`, `nanoid`, `postcss`, `source-map-js`, `vite` or `esbuild`.
- **The SHACL worker** still loads the same CommonJS packages during a validation (`lodash`, `rdf-data-factory`, `rdf-literal`) and no Comunica module.
- **Changelogs of the runtime updates:**
  - `pg` 8.21 to 8.23 handle SCRAM error responses, and add `sslnegotiation=direct` and query pipelining, which are off by default.
  - `pg` 8.21 also caps the SCRAM iteration count at 100,000 by default (`scramMaxIterations`). A server whose `scram_iterations` is set above that refuses scram-sha-256 connections from HD, and no `DB_*` variable raises the cap. PostgreSQL's default is 4,096 and HD's stack authenticates with `cert`, so HD's own setups are not affected.
  - `pg` 8.21 builds each result row with `Object.create(null)`, which its changelog does not mention. Nothing in HD relies on the prototype of a row (`hasOwnProperty`, `instanceof Object`, a template literal or `toStrictEqual` on a row).
  - `class-validator` 0.14.2 makes `forbidUnknownValues` default to `true` also when `validate` gets no options. Nest's `ValidationPipe` always passes options, and HD calls `validate` nowhere else.
  - `class-validator` 0.14.3 and 0.14.4 raise `validator`, which the lockfile already had at 13.15.35; 0.14.3 also changes `IsRgbColor`, which HD does not use.
- **Own review** (correctness and edge cases; security and supply chain; tests and documentation; then a reviewer who tried to refute each finding): six findings, all P3, none refuted, all fixed here. The in-range update of `esbuild` was left out and the note said there was none; `scramMaxIterations` was described as off by default; `npm audit`'s counts were called advisories; the null-prototype rows of `pg` and the `IsRgbColor` change were missing; and the review itself was not yet named. One finding outside the diff is [#99](https://github.com/SynArch-NL/HealthyData/issues/99).

## Remarks

- **Left out on purpose:**
  - the downgrade of `@nestjs/common` to 10.4.15 next to `@nestjs/core` 10.4.22 (which removes `file-type`) that `npm audit fix` proposes;
  - `rdf-validation`, which stays at 0.1.1 until [#89](https://github.com/SynArch-NL/HealthyData/issues/89): 0.1.2 alone has a new size limit for `xsd:string`.
- **The remaining vulnerable packages** are in NestJS 10 and Fastify 4 ([#96](https://github.com/SynArch-NL/HealthyData/issues/96)), Vitest 3 ([#93](https://github.com/SynArch-NL/HealthyData/issues/93)) and `zod` 3 ([#94](https://github.com/SynArch-NL/HealthyData/issues/94)).
- **Not changed here:** since `pg` 8.23.1 the reason given for HD's own server-name check in `pg-ssl-options.ts` and the authentication plan ("node-postgres hands Node a socket without a host name") is out of date. Behaviour does not change; [#99](https://github.com/SynArch-NL/HealthyData/issues/99) updates the text.
