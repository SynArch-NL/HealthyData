# Seed fixtures against the exclusion constraints

## Summary

`npm run seed` failed on every database created from the current schema:

```
Applying fixture 20-generic-uri-values.sql
error: there is no unique or exclusion constraint matching the ON CONFLICT specification
```

The commit "store large values and pass error codes through" (`8341a9f`) replaced the `UNIQUE ("value")` constraint of `dtDecimal`, `dtInteger`, `dtString` and `dtBinary` with `EXCLUDE USING hash ("value" WITH =)`. PostgreSQL infers an `ON CONFLICT ("value")` target only from a unique index or constraint, never from an exclusion constraint, so the three `INSERT … ON CONFLICT ("value") DO NOTHING` statements in the fixtures stopped matching the schema. The API itself was unaffected: `OneDbValueRepository` already inserts with `ON CONFLICT DO NOTHING` without a target.

Because the Docker stacks run the seed on every start of the `api` container, those stacks no longer came up. Neither CI nor a test suite ran the seed, which is why it was not caught here.

## Changes included

- `sql/fixtures/20-generic-uri-values.sql`, `sql/fixtures/30-generic-triples.sql`: `ON CONFLICT DO NOTHING` without a conflict target, the same form the repository uses. It serves both the unique constraints and the exclusion constraints, and the existing `UNION` with the stored rows still resolves the ids of values that were already present. Done for `dtBoolean` too, so every value insert in the fixtures uses one form.
- `tests/seed-fixtures.e2e-spec.ts` (new): applies `sql/fixtures/*.sql` in name order against the test database, as `scripts/seed.ts` does, twice. It checks that the fixtures write triples and values, that a second run changes no row counts, that `dtString` and `dtBoolean` hold every value once, and that no `valueList` row for those types points at a missing value. It skips itself when PostgreSQL is unreachable, like the other e2e suites, and runs in CI.
- `README.md`: the fixtures section mentions the regression test.

## Verification

- `npm run typecheck`.
- `npx vitest run tests/seed-fixtures.e2e-spec.ts` against a local PostgreSQL: both tests pass. Before the fixture change the first test fails with the error above.
- `npx vitest run tests` (complete suite, local PostgreSQL).
- A clean Docker stack of a consuming application (`npm ci && npm run build && npm run seed && npm run start` in the `api` container) seeds three fixture scripts and starts.

## Remarks

- No schema change. Databases that already exist keep working; the fixtures only apply when the seed runs.
- The seed script itself (`scripts/seed.ts`) is unchanged. The new test reproduces its loop rather than importing it, because the script connects with its own `pg` client and exits the process.
