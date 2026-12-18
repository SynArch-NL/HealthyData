# The lock resolves the fixed versions of semver and minimatch (#232)

## Summary

Two transitive production dependencies had a published advisory: `semver` 7.7.4 (GHSA-rfgr-cjwv-66j6, medium) and `minimatch` 11.0.9 (GHSA-3924-r96c-gp9w, low). The lock now resolves `semver` 7.8.6 and `minimatch` 11.0.18, versions within the ranges that their dependents declare. Neither advisory could be reached through HD. The update of `semver` changes code that HD loads; that of `minimatch` changes none, since HD never loads the installed `minimatch` (see Remarks), and keeps the lock current.

## Changes included

- `package-lock.json`, written by `npm update semver minimatch --package-lock-only` with npm 11:
  - `semver` 7.7.4 → 7.8.6, used by `fastify` and `componentsjs`;
  - `minimatch` 11.0.9 → 11.0.18, a declared dependency of `glob`, which `@fastify/static` uses;
  - `@isaacs/nonrecursive-glob-match` 1.1.0 → 1.1.9, a declared dependency of `minimatch` 11.0.18 (`^1.1.8`).
- `package.json` does not change, and no package is added or removed.

## Verification

- `npm ci` installs the lock; `npm ls semver minimatch` shows only the new versions, and `npm audit --omit=dev` finds no vulnerability.
- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents` and `npm test` against a disposable PostgreSQL: the 1,635 tests of the 98 test files pass. `npm run check:mutations`: 14 of 14 mutations rejected.
- What runs: `require('fastify')` loads the installed `semver`; `require('glob')`, as `@fastify/static` resolves it, loads only `glob`'s own bundle and modules of Node.
- The own review, by two reviewers (supply chain and security; correctness, compatibility and documentation) and a third who tried to refute their findings, found two P3s, both in this note and the issue, and refuted none. The note said that `minimatch` requires `@isaacs/nonrecursive-glob-match` 1.1.9 as if that decided what runs, while `minimatch` and `glob` inline their dependencies; and it said that `@fastify/static` calls `glob` at startup, while it only loads it. Both are corrected below and in the issue. The review found the lock entries, licences, provenance and the behaviour of the new `semver` for Fastify's plugin check in order.

## Remarks

- Why neither advisory could be reached. `semver`: `fastify` parses a version range only to check the Fastify version that a plugin requires, from the plugin's own metadata, and `componentsjs` parses single versions (`major`, `gt`, `valid`), which the advisory does not cover. `minimatch`: `glob` 14.0.6 is a self-contained bundle with `minimatch` 11.0.5 inside, outside the advisory's range (11.0.6 to 11.0.9), so the installed `minimatch` is not loaded at all; and `@fastify/static` calls `glob` only with `wildcard: false`, which `@nestjs/swagger` does not set, so `glob` is loaded but not called.
- Since `minimatch` 11.0.16 and in `glob` 14, the default entry is a bundle that inlines the package's dependencies (`balanced-match`, `brace-expansion`, `@isaacs/nonrecursive-glob-match`, and in `glob` also `minimatch`). Their lock entries do not decide the code that runs, and `npm audit` and `overrides` do not see the inlined copies: an advisory on one of them is fixed by a new release of the package that inlines it, not by the lock.
