# An all-or-nothing batch with two spellings of one value answers 201

## Summary

Issue [#122](https://github.com/SynArch-NL/HealthyData/issues/122). A batch stores its values in bulk (`storeValuesInTransaction`).

- **How it went wrong:** it grouped the inputs by a JavaScript key and named every typed value id in one `valueList` upsert. Two inputs that the database stores as one value got two keys and one stored row, and the upsert then named that row twice in one statement: SQLSTATE `21000`, a `500` for valid input.
  - For example, `"13:45:00.1"` and `"13:45:00.10"` as `xsd:time`, which the mapping kept as sent.
  - Or two strings that differ only in a lone surrogate, which become the same UTF-8.
- **Now:** `insertValueLists` passes each value id once, so the database decides identity. `xsd:time` gets its canonical form in the mapping, as PostgreSQL writes a time back.

## Changes included

- `src/infrastructure/onedb-values/one-db-value.repository.ts`: `insertValueLists` takes each value id once.
- `src/infrastructure/onedb-values/one-db-value.mapping.ts`: `xsd:time` without trailing zeros in its fraction, and without a fraction of zero.
- Tests:
  - `tests/batch-value-identity.e2e-spec.ts` (new): the request of the issue answers `201` with one stored time and one triple. For each table that normalizes a value, or that PostgreSQL stores alike where JavaScript tells the inputs apart, two inputs of one value give one stored value and one `valueList` row: `dtTime`, `dtDecimal`, `dtLong`, `dtDouble`, `dtDateTime`, `dtBinary`, `dtString` and `dtLangString`.
  - `tests/onedb-values/one-db-value.mapping.spec.ts`: the canonical form of `xsd:time`.
- `docs/api/api-layer.md` ("Dates and times"): the canonical form of `xsd:time`.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16.
- With the source of `main`, four of the new e2e tests fail: the request of the issue, `dtTime`, `dtString` and `dtLangString`.

## Remarks

- The single-triple and transaction paths store one value per statement and are unchanged.
- One canonical form per datatype as a whole is #140.
