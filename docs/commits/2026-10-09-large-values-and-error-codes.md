# Large values and error codes

## Summary

This change contains two generic improvements for all consumers.

**Large values.** Texts and binary values larger than about 2.7 KB when stored were rejected with `500 Database query failed`. Cause:

- every `dt*` table had a `UNIQUE ("value")` constraint;
- PostgreSQL limits a btree index entry to 2704 bytes (`index row size … exceeds btree version 4 maximum 2704`).

Measured on `main` `e4bbfa1`:

- random text of 2700 bytes and binary data of 3000 bytes were rejected;
- so was 100,000 characters of running text;
- as a result, images and long documentation could not be stored.

The variable-length tables (`dtDecimal`, `dtInteger`, `dtString`, `dtBinary`) now keep their values unique with an exclusion constraint over a hash index (`ex_<table>_value`):

- a hash index stores only a hash code and compares the values themselves;
- uniqueness therefore stays exact, without a collision risk and without a size limit;
- tables with fixed-size values keep their btree constraint.

**Error codes.** A 503 from validation (`ValidationEngineFailure`, `ValidationTimeout`, `ValidationResourceLimit`) returned only a message text, because the exception filter dropped the `code`. The error response now contains `code` and `retryable` when the exception has them. This is backwards compatible: they are only extra fields.

## Changes included

- `sql/OneDB Postgres.sql`
  - btree constraints only for `dtShort`, `dtInt`, `dtLong`, `dtFloat`, `dtDouble`, `dtDate`, `dtTime`, `dtDateTime` and `dtBoolean`;
  - `EXCLUDE USING hash ("value" WITH =)` for the four variable-length tables;
  - existing databases are converted during the idempotent schema application. First the exclusion constraint is added, which checks the stored values for uniqueness, then the old btree constraint is dropped, in one transaction. The data is preserved.
- `src/infrastructure/onedb-values/one-db-value.repository.ts`
  - `insertTypedValues` writes with `ON CONFLICT DO NOTHING`. A conflict target is not possible with exclusion constraints, and this way an existing value stays untouched.
  - A second statement looks up the IDs through `unnest(…) WITH ORDINALITY`. That statement sees new and existing values, and the IDs are guaranteed to come back in input order, which the storage service relies on.
  - `insertTypedValue` uses the same path.
- `src/infrastructure/onedb-values/value-storage.service.ts`
  - the fallback on a unique violation for typed values has been removed, because the repository reuses existing values itself;
  - the fallback for `valueList` remains.
- `src/common/filters/all-exceptions.filter.ts`: passes `code` (text) and `retryable` (boolean) through from the exception response.
- `README.md` and `docs/api/api-layer.md`: the uniqueness per table, the removal of the 2704-byte limit and the new error fields.
- `sql/OneDB Deduplicate Existing Values.sql`: the comment also mentions the exclusion constraints.

## Verification

- `npm run typecheck` and `npm run build`.
- `npx vitest run` against a temporary PostgreSQL 16 (`postgres:16-alpine`): 24 test files, 184 tests passed. New:
  - text of 100,000 and binary data of 32,768 bytes are stored, reused and read back exactly;
  - through `POST /triples/batch` a literal of 50,000 characters and an `xsd:hexBinary` of 30,000 bytes are stored and returned through `GET /triples`;
  - a batch with new, existing and repeated values returns the IDs in input order;
  - the constraints per table are correct;
  - a database with the old btree constraint is converted while keeping its values;
  - the exception filter passes `code` and `retryable` through, and adds nothing without a code.
- Manually with `psql`:
  - a database with the schema of `main` and existing values was converted with the new schema, and the new schema was then applied once more;
  - the values were preserved, a duplicate value was not stored again, and a value of 64,000 characters was stored.
- The trigger and the measurements come from WebArchi (iteration 4, work set 5): storing models with images and long documentation.

## Remarks

- A hash index supports only equality. Storage looks up values exclusively by equality, so there is no route that needs a range over text or binary values.
- The request body limit (`HTTP_BODY_LIMIT_BYTES`) remains the limit on the size of one write.
