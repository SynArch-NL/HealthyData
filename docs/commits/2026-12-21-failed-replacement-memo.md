# A replacement that fails again after the files in use were restored is tried and logged again (#270)

## Summary

When renewed certificate files cannot be loaded, HD keeps serving the current ones, logs it once, and remembers the content, so that a periodic check of the same broken files costs a hash and logs nothing more. That memo was forgotten only when another replacement loaded. When the files in use were written back and the same broken files then returned, HD neither tried them again nor logged a line, for the listener's certificate and for the database client certificate alike. `WatchedPemMaterial`, the reload that both share, now forgets the memo when a check finds the files back at the content in use, so the broken files are tried and logged again when they return.

## Changes included

- `src/infrastructure/tls/watched-pem-material.ts`: `replacement()` forgets the content of the last failed replacement when the files hold the content in use again; the comments of the class and of the method say so.
- `tests/tls/tls-context.spec.ts`: a test for the listener that replaces the certificate with one whose key is not its own, writes the served certificate back and writes the broken one again, and expects two failure lines, and no third on another check of the same files. It writes the served files back in `finally`, for the tests that follow.
- `tests/db/pool-rotation.spec.ts`: the same test for the database pool, with the renewed certificate next to the old key; the pool is not replaced.

## Verification

- Both new tests fail without the change in `watched-pem-material.ts` (one failure line instead of two after the third step), and pass with it; five runs of both files in a row passed.
- The existing reload and rotation tests of both files pass.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` against a disposable PostgreSQL 16 and `npm run check:mutations` pass.
- The independent review follows on the pull request.

## Remarks

- HD forgets the failed replacement only when a check finds the files in use: after their folder's events have settled, or at the periodic check. Files that are written back and replaced by the same broken files again before a check runs are not seen as a return, and stay silent as before.
- Not included, as the issue says: how often a broken replacement is checked. A periodic check of the same broken files still logs once.
