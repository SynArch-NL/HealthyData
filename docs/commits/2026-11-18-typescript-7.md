# HD builds with TypeScript 7

## Summary

Issue [#95](https://github.com/SynArch-NL/HealthyData/issues/95). HD built with TypeScript 5.9.3; the current release is 7.0.2. The build relies on `tsc` emitting decorator metadata (`design:paramtypes`), which the global `ValidationPipe` uses to find a DTO. TypeScript 7 emits it. The JavaScript of the build is the same as with 5.9, apart from line breaks and one marker, and the built app refuses an invalid request body with 400 as before. `npm run build` and `npm run typecheck` now run TypeScript 7.

TypeScript 7.0 ships no compiler API. `@swc-node/register`, which runs `npm run dev`, loads that API from the package `typescript`. So `typescript` becomes an alias of `@typescript/typescript6`, which re-exports the TypeScript 6 API. That is the side-by-side setup the TypeScript 7 announcement recommends; #111 removes the alias once `npm run dev` works without it.

## Changes included

- **`package.json`, `package-lock.json`:**
  - `@typescript/native` `npm:typescript@^7.0.2`: TypeScript 7.
  - `typescript` `npm:@typescript/typescript6@^6.0.2`: the TypeScript 6 API, through `typescript` 6.0.3 under the name `@typescript/old`. That package installs a `tsc` command of its own, so `node_modules/.bin/tsc` is TypeScript 7 only by npm's link order: an `npm install` that changes only `@typescript/old` links it to TypeScript 6.
  - `build` and `typecheck` therefore call `node node_modules/@typescript/native/bin/tsc` rather than `tsc`.
  - TypeScript 7's compiler is a native binary in one optional package per platform (20); npm installs only the one for the machine. The lockfile goes from 686 to 708 entries. No new package has an install script.
- **`tsconfig.json`:** `module` `node20` and `moduleResolution` `node16`, as TypeScript 7 removed `moduleResolution` `node` (`node10`).
  - Both still emit CommonJS for this package, which has no `"type": "module"`, and resolve packages through their `exports`.
  - `node20` rather than `node16`: under `node16`, TypeScript refuses an import of an ESM-only package from CommonJS (TS1479), which the authentication plan needs for `jose` 6 (#83); Node 22 loads such a package through `require`. The build is the same with either.
- **`AGENTS.md`:** the TypeScript settings, why `typescript` is an alias, and that whatever needs TypeScript 7 calls its compiler by path.

## Verification

- **Typecheck and build:** `npm run typecheck` (`src`, `scripts` and `tests`) and `npm run build` pass on TypeScript 7.0.2 without a code change.
- **The full suite** passes against a temporary PostgreSQL 16 through `npm run test:integration`: 54 files, 504 tests (the tests run through SWC and do not use `tsc`).
- **The build output, compared with TypeScript 5.9.3 on `main`:**
  - the same 276 files: 92 each of JavaScript, declarations and source maps;
  - `design:paramtypes` 37 times, `design:type` 166 times and `design:returntype` 14 times in both;
  - the JavaScript differs in two ways only: the `__metadata` arrays sit on one line, and `scripts/triple-batch-performance.js`, which has no `import` or `export`, gains an `__esModule` marker. With `module` `node16` or `node20`, `moduleDetection` resolves to `force` (`tsc --showConfig`, also on 5.9), so every file is a module;
  - 9 declaration files differ in form only (the order of union members and members, quote style, `export {}` in that script), and every source map differs.
- **The compiler of the scripts:** with `node_modules/.bin/tsc` linked to TypeScript 6, `npm run typecheck -- --version` still reports 7.0.2.
- **DTO validation:** the built app (`node dist/src/main.js`) and `npm run dev` both answer `POST /triples` with an invalid body and `GET /triples?limit=abc` with 400 and class-validator's messages.
- **`npm ci` (npm 10 on Node 22):** works. `node_modules/@typescript/native/bin/tsc --version` is 7.0.2, and `require('typescript')` gives 6.0.3. `npm ls` reports only the five unused packages that npm 10 installs since Vitest 5.
- **The lockfile:** every entry comes from the npm registry with an integrity hash. `typescript` 7.0.2 and its platform packages are published by `microsoft1es`, and `@typescript/typescript6` by `typescript-deploys`. Both are maintainers of `typescript` with a Microsoft address, as is `typescript-bot`, which published 5.9.3 and 6.0.3. None of these releases has provenance, as before. `@typescript/native` and `@typescript/old` exist only as aliases, not as registry packages, and the `@typescript` scope belongs to the TypeScript organisation.
- **Own review** (correctness and edge cases; security and supply chain; tests and documentation; then a reviewer who tried to refute each finding). Five findings, all P3 (two reported as P2 and lowered), none refuted:
  - fixed here: `tsc` depended on npm's link order; `node16` refused what the authentication plan needs; this note overstated the sameness of the build and gave the wrong cause of `force`;
  - no check in CI that the `tsc` build emits decorator metadata, a gap that is the same on `main`: [#110](https://github.com/SynArch-NL/HealthyData/issues/110);
  - the temporary alias was a to-do outside an issue: [#111](https://github.com/SynArch-NL/HealthyData/issues/111).

## Remarks

- **The alias is temporary** ([#111](https://github.com/SynArch-NL/HealthyData/issues/111)). `@swc-node/register` 1.12.1, its latest release, still declares `typescript` `>= 4.3 < 7` and fails on TypeScript 7 (`Cannot read properties of undefined (reading 'Js')`); its issue swc-project/swc-node#1049 is open. TypeScript 7.1 is to ship a new API.
- **`@nestjs/swagger`** also loads the TypeScript API, but only in its compiler plugin, which HD does not use.
- **Not tried on Windows.** TypeScript 7 ships its compiler for Windows as a native package too. The ACL problem of `@swc/core` concerns that package's native addon cache; whether TypeScript's binary is affected is not known.
