# Workstation Test Enablement

## Summary

This change set makes the repository fully testable locally on this workstation and fixes a few problems that came up while running the build, test and runtime checks.

## Changes included

- `CONTRIBUTING.md`
  - Repository agreement added that every commit gets its own Markdown summary under `docs/commits/`.
- `package.json`
  - `start` and `start:prod` now point to `dist/src/main.js`, so the runtime scripts match the actual TypeScript build output.
- `src/common/logging/log-levels.ts`
  - Stricter typing added for log levels, so `typecheck` and `build` pass under `strict` TypeScript.
- `src/api/health/health.controller.ts`
  - Explicit `@Inject(HealthService)` added for more stable dependency injection in the Vitest/Nest test environment.
- `src/application/services/health.service.ts`
  - Explicit `@Inject(DatabaseService)` added for more stable dependency injection in the Vitest/Nest test environment.
- `vitest.config.ts`
  - `tests/setup.ts` excluded as a test suite, so Vitest does not wrongly run the setup file as a test file.
- `.gitignore`
  - Temporary health check log files are now ignored through `.tmp-health-*.log`.
- `package-lock.json`
  - Lockfile added after the local dependency installation with `npm install`.

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`
- runtime health check through `GET /health`

## Remarks

- The local `.env` is deliberately not included in Git and is already listed in `.gitignore`.
- The temporary health check log files are now ignored as well, so they no longer show up in the working tree.
