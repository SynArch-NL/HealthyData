# The lock resolves the fixed versions of semver and minimatch (#232)

## Summary

Two transitive production dependencies had a published advisory: `semver` 7.7.4 (GHSA-rfgr-cjwv-66j6, medium) and `minimatch` 11.0.9 (GHSA-3924-r96c-gp9w, low). The lock now resolves `semver` 7.8.6 and `minimatch` 11.0.18, versions within the ranges that their dependents declare. Neither advisory could be reached through HD; the update keeps the dependencies current.

## Changes included

- `package-lock.json`, written by `npm update semver minimatch --package-lock-only` with npm 11:
  - `semver` 7.7.4 → 7.8.6, used by `fastify` and `componentsjs`;
  - `minimatch` 11.0.9 → 11.0.18, used by `glob`, which `@fastify/static` uses;
  - `@isaacs/nonrecursive-glob-match` 1.1.0 → 1.1.9, which `minimatch` 11.0.18 requires (`^1.1.8`).
- `package.json` does not change, and no package is added or removed.

## Verification

- `npm ci` installs the lock; `npm ls semver minimatch` shows only the new versions, and `npm audit --omit=dev` finds no vulnerability.
- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents` and `npm test` against a disposable PostgreSQL: the 1,635 tests of the 98 test files pass. `npm run check:mutations`: 14 of 14 mutations rejected.

## Remarks

- Why neither advisory could be reached: `fastify` parses a version range only to check the Fastify version that a plugin requires, from the plugin's own metadata; `componentsjs` parses single versions (`major`, `gt`, `valid`), which the `semver` advisory does not cover; and `@fastify/static` calls `glob` once at startup with options of its own configuration, so no caller chooses the options of `minimatch()`.
