# A replacement that fails again after the files in use were restored is logged again (#270)

## Summary

When renewed certificate files cannot be loaded, HD keeps serving the current ones, logs it once, and remembers the content, so that a periodic check of the same broken files costs a hash and logs nothing more. That memo was forgotten only when a check found another replacement. When the files in use were written back and the same broken files then returned, HD neither tried them again nor logged a line, for the listener's certificate and for the database client certificate alike. `WatchedPemMaterial`, the reload that both share, now forgets the memo when a check finds the files back at the content in use, so the broken files are tried and logged again when they return.

The database pool has a second memo, for renewed files that load but that PostgreSQL refuses: it tries them again on every check and logs once. It too was kept when the files in use were written back, so the same files that returned were tried without a line. It is now forgotten whenever a check finds the files without them.

## Changes included

- `src/infrastructure/tls/watched-pem-material.ts`: `replacement()` forgets the content of the last failed replacement when the files hold the content in use again; the comments of the class and of the method say when a failure is reported again, and that this needs a check that sees the files.
- `src/infrastructure/db/database.service.ts`: `replacePool()` forgets the content that could not connect when the files no longer hold it (any result of `replacement()` but `loaded`); the comments of both fields say so.
- `tests/tls/tls-context.spec.ts`: a test for the listener that replaces the certificate with one whose key is not its own, writes the served certificate back and writes the broken one again, and expects two failure lines, and no third on another check of the same files. It writes the served files back in `finally`, for the tests that follow.
- `tests/db/pool-rotation.spec.ts`: the same test for the database pool, with the renewed certificate next to the old key; the pool is not replaced. A second test does the same with renewed files that load and that PostgreSQL refuses: one line while they stay, none when the files in use return, a second when they come back.

## Verification

- The two tests of a failed load fail without the change in `watched-pem-material.ts` (one failure line instead of two after the third step), and pass with it; five runs of both files in a row passed. The test of a refused connection fails without the change in `database.service.ts` in the same way.
- The existing reload and rotation tests of both files pass.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` against a disposable PostgreSQL 16 and `npm run check:mutations` pass (2,067 tests).
- The own review (two reviewers: correctness and edge cases; tests, documents and security; then a check of each finding) found no P0 to P2 and no security finding. Its two P3s are fixed: the pool's memo of a refused connection had the same gap, and the comments now say when a failure is reported again. Seen and left, outside the diff (P3): a replacement that the listener's `setSecureContext` refuses after it loaded is logged on every check, which the load, building a context from the same files, makes practically unreachable.

## Remarks

- HD forgets the failed replacement only when a check finds the files in use: after their folder's events have settled, or at the periodic check. Files that are written back and replaced by the same broken files again before a check runs are not seen as a return, and stay silent as before.
- Not included, as the issue says: how often a broken replacement is checked. A periodic check of the same broken files still logs once.
