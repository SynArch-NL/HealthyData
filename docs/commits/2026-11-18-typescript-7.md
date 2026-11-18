# HD builds with TypeScript 7

## Summary

Issue [#95](https://github.com/SynArch-NL/HealthyData/issues/95). HD built with TypeScript 5.9.3; the current release is 7.0.2. The build relies on `tsc` emitting decorator metadata (`design:paramtypes`), which the global `ValidationPipe` uses to find a DTO. TypeScript 7 emits it. The build output is the same as with 5.9, apart from line breaks, and the built app refuses an invalid request body with 400 as before. `tsc` is now TypeScript 7.

TypeScript 7.0 ships no compiler API. `@swc-node/register`, which runs `npm run dev`, loads that API from the package `typescript`. So `typescript` becomes an alias of `@typescript/typescript6`, which re-exports the TypeScript 6 API. That is the side-by-side setup the TypeScript 7 announcement recommends.

## Changes included

- **`package.json`, `package-lock.json`:**
  - `@typescript/native` `npm:typescript@^7.0.2`: TypeScript 7, which provides the `tsc` command.
  - `typescript` `npm:@typescript/typescript6@^6.0.2`: the TypeScript 6 API, through `typescript` 6.0.3 under the name `@typescript/old`. It provides only a `tsc6` command, so `tsc` stays TypeScript 7.
  - TypeScript 7's compiler is a native binary in one optional package per platform (20); npm installs only the one for the machine. The lockfile goes from 688 to 710 entries. No new package has an install script.
- **`tsconfig.json`:** `module` and `moduleResolution` `node16`, as TypeScript 7 removed `moduleResolution` `node` (`node10`). `node16` still emits CommonJS for this package, which has no `"type": "module"`, and resolves packages through their `exports`.
- **`AGENTS.md`:** the TypeScript settings, and why `typescript` is an alias.

## Verification

- **Typecheck and build:** `npm run typecheck` (`src`, `scripts` and `tests`) and `npm run build` pass on TypeScript 7.0.2 without a code change.
- **The full suite** passes against a temporary PostgreSQL 16 through `npm run test:integration`: 54 files, 504 tests (the tests run through SWC and do not use `tsc`).
- **The build output, compared with TypeScript 5.9.3 on `main`:**
  - the same 92 files, with `design:paramtypes` 37 times and `design:type` 166 times in both;
  - the JavaScript differs in two ways only: the `__metadata` arrays sit on one line, and `scripts/triple-batch-performance.js`, which has no `import` or `export`, gains an `__esModule` marker: `moduleDetection` now resolves to `force` (`tsc --showConfig`), so every file is a module.
- **DTO validation:** the built app (`node dist/src/main.js`) and `npm run dev` both answer `POST /triples` with an invalid body and `GET /triples?limit=abc` with 400 and class-validator's messages.
- **`npm ci` (npm 10 on Node 22):** works. `tsc --version` is 7.0.2, and `require('typescript')` gives 6.0.3. `npm ls` reports only the five unused packages that npm 10 installs since Vitest 5.
- **The lockfile:** every entry comes from the npm registry with an integrity hash. `typescript` 7.0.2 and its platform packages are published by `microsoft1es`, and `@typescript/typescript6` by `typescript-deploys`. Both are maintainers of `typescript` with a Microsoft address, as is `typescript-bot`, which published 5.9.3 and 6.0.3. None of these releases has provenance, as before.

## Remarks

- **The alias is temporary.** `@swc-node/register` 1.12.1, its latest release, still declares `typescript` `>= 4.3 < 7` and fails on TypeScript 7 (`Cannot read properties of undefined (reading 'Js')`); its issue swc-project/swc-node#1049 is open. TypeScript 7.1 is to ship a new API. The alias can go once `@swc-node/register` works without the TypeScript 6 API.
- **`@nestjs/swagger`** also loads the TypeScript API, but only in its compiler plugin, which HD does not use.
- **Not tried on Windows.** TypeScript 7 ships its compiler for Windows as a native package too. The ACL problem of `@swc/core` concerns that package's native addon cache; whether TypeScript's binary is affected is not known.
