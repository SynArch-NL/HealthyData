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
  - `tests/batch-value-identity.e2e-spec.ts` (new):
    - the request of the issue answers `201` with one stored time and one triple;
    - for each table that normalizes a value, or that PostgreSQL stores alike where JavaScript tells the inputs apart, two inputs of one value give one stored value and one `valueList` row. The tables are `dtTime`, `dtDecimal`, `dtLong`, `dtShort`, `dtInt`, `dtInteger`, `dtDouble`, `dtFloat`, `dtDateTime`, `dtBinary`, `dtString`, `dtIri`, `dtTypedLiteral` (in the value and in its datatype) and `dtLangString`.
  - `tests/onedb-values/one-db-value.mapping.spec.ts`: the canonical form of `xsd:time`.
- `docs/api/api-layer.md` ("Dates and times"): the canonical form of `xsd:time`.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16.
- With the source of `main`, seven of the new e2e tests fail: the request of the issue, `dtTime`, `dtString`, `dtIri`, both `dtTypedLiteral` cases and `dtLangString`.
- Own review: two reviewers (correctness and security; tests and documentation), then a reviewer who tried to refute every finding. No P0 to P2. These P3 findings stood and are fixed:
  - **The test left out tables that the fix covers:** `dtIri`, `dtTypedLiteral`, and the integer and float tables.
  - **Two bullets of "Dates and times" were out of order.**
  - **A comment named an example that the time's canonical form now prevents.**

  Out of scope, as a follow-up issue: strings that are not well-formed Unicode are stored with U+FFFD in place of a lone surrogate, so the dry-run state hash leaves such a subject out ([#176](https://github.com/SynArch-NL/HealthyData/issues/176)).

## Remarks

- The single-triple and transaction paths store one value per statement and are unchanged.
- One canonical form per datatype as a whole is #140.
