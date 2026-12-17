# Scripts, configuration and files that nothing uses are removed (#155)

## Summary

Leftovers of earlier setups are gone from the scripts, the compiler and test configuration and the SQL files, and what remains is named by a document that says when it is used. The schema file no longer converts databases from before 26 October 2026: every database in use has had those conversions. It refuses such a database instead of reading its IRIs as strings.

## Changes included

Scripts and configuration:

- `smoke:triple-batch-performance` and its script are removed. It sent no credential, so it had answered `401` since 20 October; the owner decided that HD has no performance budget.
- `start:prod` (the same as `start`) and `start:dev` (an alias of `dev`) are removed.
- `tsconfig.build.json` no longer writes declaration files or source maps, which nothing read, and builds `src/` and the script of `npm run check:build` only: 95 files in `dist/` instead of 303.
- `resolveJsonModule`, `globals: true` of Vitest and its `vitest/globals` types are removed; nothing imports JSON, and every spec imports from `vitest`.
- `.gitignore` drops five patterns of files that nothing creates. `.env.local` stays: it can hold passwords, and a file of that name must not reach Git by accident.
- The init scripts in `docker/postgres/initdb` are executable, so PostgreSQL's entrypoint runs them instead of reading them into its own shell, where their `set -eu` applied to the rest of the entrypoint.
- The Postman collection is removed; it covered 4 of 14 routes, and `/docs` describes them all.

SQL:

- `sql/OneDB Deduplicate Existing Values.sql` is removed. It repaired databases from before the constraints of April.
- `sql/OneDB Postgres.sql` loses four conversions: the value type of each `dt` table, the btree constraints that the exclusion constraints replaced (9 October), the renaming of every catalog row and back on each run, and the split of IRIs and typed literals from the strings (ADR 0002, 26 October). The first three are older than the split, so a catalog whose row 14 is `dtIri` proves them all (but for a database from before 16 April to which a later version was applied: that only gave row 14 its new name, and HD cannot read it, before this change or after it). Any other filled catalog is refused, before anything changes, with a hint that names commit `ae4abce`, the last version with the conversions, or says that no version converts the database (from before 16 April, when row 14 was `dtNChar`).
- The catalog is filled with `ON CONFLICT DO NOTHING`, so applying the file again writes no row.
- `sql/OneDB Owner Role.sql` hands over tables only. The views, types and routines it also handled are not allowed by the storage constraint, and the schema step creates everything as `onedb_owner` anyway.

Tests and documents:

- `tests/schema-term-kind-split.e2e-spec.ts` and three tests of the removed blocks are gone. `tests/onedb-schema.e2e-spec.ts` now also checks that a second run writes no catalog row, that a database from before ADR 0002 is refused, with either catalog, that the file is one transaction, and that an empty database gets the whole catalog.
- The removed test of the split also was the only one for the host rules of the API's own IRI check. Its 79 examples are now in `tests/domain/lexical/value-lexical.spec.ts`, with the verdict written out.
- The test bootstrap no longer empties three tables first. Only the removed deduplication test could leave rows that the schema refuses.
- The README lists every file in `sql/` and `scripts/` with when it is used, and says that the fixtures are applied in the order of their names. `CONTRIBUTING.md` and `AGENTS.md` ask for one note per pull request, as is done. ADR 0002 and the decision index record the removal of the split and its condition. `docs/operations/pki.md` loses the two procedures that moved volumes from before 27 October: the schema step now refuses nearly all of those. The documents and the test database guard no longer say that suites drop and alter objects.

## Verification

- The old and the new schema file give the same database: `pg_dump` of a database made with each, and of one made with the old file on which the new one ran twice, differ only in the position of catalog row 14.
- Databases made with each numbering of the catalog: those of `d542d19`, `0084e59` (April), `00c8ca5` and `a1d513a` (12 October) are refused, and those of `e2286c4`, `2c83535` and `ae4abce` are accepted. A refused one keeps its catalog rows; that of 12 October is accepted after the file of `ae4abce`.
- On an empty volume, the `postgres:16-alpine` entrypoint reports "running" for each of the three init scripts, and initialisation completes.
- `npm run typecheck`, `npm run build`, `npm run check:build` and the full `npm test` pass (95 files, 1,448 tests).
- Own review before the pull request was marked ready (correctness, security, tests and documentation): nothing at P0 to P2 and nine P3 findings. Eight are fixed; among them the check that let the databases of April through, and the lost examples of the IRI check. One stays, see Remarks. A second review, of those fixes, found three wrong sentences and no defect in behaviour.

## Remarks

- A backup from between 16 April and 26 October can still be restored: ADR 0002, rule 4, says how.
- A view or function that a superuser adds to `public` by hand now keeps its owner, and `OneDB API Role.sql` grants `onedb_api` the rows of a view. No schema version creates one, the storage constraint forbids it and `onedb_api` cannot, so this stays; the role file warns about it.
- The defaults of `.env.example` for a local PostgreSQL without TLS, which the issue names too, need no change: since 25 November the README says how to get that database for `npm run dev`.
