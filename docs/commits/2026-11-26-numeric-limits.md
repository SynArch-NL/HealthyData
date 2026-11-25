# A number beyond PostgreSQL's numeric limits answers 400

## Summary

Issue [#178](https://github.com/SynArch-NL/HealthyData/issues/178). PostgreSQL's `numeric` holds at most 131,072 digits before the decimal point and 16,383 after it. HD's storage mapping for `xsd:decimal` and `xsd:integer` checked the lexical form but not these limits. A value beyond them, such as a decimal with 16,384 fraction digits, passed the mapping and then failed in PostgreSQL (SQLSTATE 22003): the write answered `500` "Database query failed", and a dry run answered `200`, because it judges the value before PostgreSQL sees it.

The storage mapping now refuses such a value with `400`, with a message that names the limit. The mapping runs for every write route and for a dry run, so they all refuse it alike.

## Changes included

- `src/infrastructure/onedb-values/one-db-value.mapping.ts`: `normalizeDecimalStorageValue` and `normalizeCanonicalIntegerValue` check the canonical value against `NUMERIC_MAX_INTEGER_DIGITS` (131,072) and `NUMERIC_MAX_FRACTION_DIGITS` (16,383). The canonical value has no leading zeros and no trailing zeros in its fraction, as PostgreSQL stores it, so those do not count.
- `tests/onedb-values/one-db-value.mapping.spec.ts`:
  - a decimal and an integer at and one past each limit;
  - the legacy `numeric` type;
  - leading and trailing zeros, which do not count.
- `tests/numeric-limits.e2e-spec.ts` (new):
  - a decimal with too many fraction digits (the steps of the issue), a decimal with too many integer digits, and an `xsd:integer` with too many digits;
  - each through `POST /triples`, both batch modes and a dry run of `POST /triples/transaction`, answering `400` with the limit and storing nothing;
  - a value at both limits, stored and read back as before.
- `docs/api/api-layer.md`:
  - "Triple input" gives the limits;
  - the dry run of "Exact Replacement" no longer names the gap.

## Verification

- The limits were measured on PostgreSQL 16:
  - 131,072 integer digits and 16,383 fraction digits are stored;
  - one more of either answers "value overflows numeric format".
- With `main`'s code the new e2e test reproduced the issue: the three cases answered `500`, and the value at the limits was stored.
- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 79 files, 904 tests.
- Each change below, applied alone to the mapping, makes tests of the mapping spec or the new e2e file fail:

  | Change | Failing tests |
  | --- | --- |
  | No limit for `xsd:integer` | 2 |
  | No limit for `xsd:decimal` | 3 |
  | The fraction limit one digit too strict (`>=`) | 2 |
  | The integer digits of a decimal not checked | 2 |
  | The digits counted on the raw input instead of the canonical value | 1 |

## Remarks

- The limits are those of PostgreSQL's unconstrained `numeric`, the column type of `dtDecimal` and `dtInteger`.
- The own review is still to come.
