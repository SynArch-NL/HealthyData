# CI checks that the tsc build emits decorator metadata

## Summary

Issue [#110](https://github.com/SynArch-NL/HealthyData/issues/110). The global `ValidationPipe` finds a DTO through decorator metadata (`design:paramtypes`); without it, class-validator rules on request bodies and queries are skipped silently. The tests compile through SWC and guard that compiler only. CI built with `tsc` but never loaded the build, so a `tsc` that emitted no metadata still passed every check.

`npm run check:build` now loads the build and fails when a whole `@Body()` or `@Query()` parameter does not resolve to a class with validation rules. CI runs it after `npm run build`.

## Changes included

- **`scripts/dto-validation-metadata.ts`:** the check that `tests/dto-validation-metadata.spec.ts` held: collect the controllers of `AppModule` and its imports, and the type each whole `@Body()` and `@Query()` parameter resolves to through `design:paramtypes`. The spec and the new script share it.
- **`scripts/check-build-metadata.ts`:** runs that check on `AppModule`, requires `TriplesController.findTriples` to resolve to `TripleQueryDto`, and exits 1 with a list of the parameters that would go unvalidated.
  - `tsc` compiles it with the app, and `npm run check:build` runs the compiled copy with plain `node` (`node dist/scripts/check-build-metadata.js`). So it checks the app as `npm start` runs it, with no transform in between.
  - Run from source through tsx, which emits no metadata, it fails, as it should.
- **`package.json`:** the script `check:build`.
- **`.github/workflows/ci.yml`:** `npm run check:build` after `npm run build` in the test job.
- **`tests/dto-validation-metadata.spec.ts`:** uses the shared functions; what it checks is unchanged.
- **`docs/api/api-layer.md`:** what guards the metadata, per runner. The tests are covered by SWC's checks, the `tsc` build by `npm run check:build`, and `npm run dev` by nothing automated: the TLS smoke test starts HD that way but sends no invalid body.
- **`AGENTS.md`, `README.md`:** the new command, and the CI steps.

## Verification

- **The normal build passes:** `npm run build` followed by `npm run check:build` reports 9 `@Body()` and `@Query()` parameters that resolve to validated DTOs, and exits 0. It runs without any environment variables.
- **A build without metadata fails:**
  - `tsc -p tsconfig.build.json --emitDecoratorMetadata false` builds without error and with no `design:paramtypes`.
  - `npm run check:build` then exits 1 and names every parameter, starting with `TriplesController.findTriples (query) resolves to undefined, not TripleQueryDto`.
- **From source through tsx,** the script fails the same way.
- **Tests:** `npm run typecheck` passes, and the full suite passes against a temporary PostgreSQL 16 through `npm run test:integration` (54 files, 505 tests), including `tests/dto-validation-metadata.spec.ts` and `tests/package-dependencies.spec.ts`, which checks the new imports in `scripts/`.

## Remarks

- **The check covers whole `@Body()` and `@Query()` parameters,** as the spec does. A named field such as `@Query('limit')` is a primitive the pipe does not validate as a DTO. Constructor injection does not depend on metadata, since every constructor names its tokens with `@Inject`.
- **`npm run dev` stays without an automated check.** One invalid request in the TLS smoke test would cover it. That is not part of #110.
