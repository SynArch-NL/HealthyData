# A number beyond PostgreSQL's numeric limits answers 400

## Summary

Issue [#178](https://github.com/SynArch-NL/HealthyData/issues/178). PostgreSQL's `numeric` holds at most 131,072 digits before the decimal point and 16,383 after it. HD's storage mapping for `xsd:decimal` and `xsd:integer` checked the lexical form but not these limits. A value beyond them, such as a decimal with 16,384 fraction digits, passed the mapping and then failed in PostgreSQL (SQLSTATE 22003): the write answered `500` "Database query failed", and a dry run answered `200`, because it judges the value before PostgreSQL sees it.

The storage mapping now refuses such a value with `400`, with a message that names the limit. The mapping runs for every write route and for a dry run, so they all refuse it alike. The work before the check is linear in the length of the value: the trailing zeros of a fraction were stripped with a regex that takes quadratic time on many zeros that a non-zero digit ends, and an integer was parsed with `BigInt` before its digits were counted.

## Changes included

- `src/infrastructure/onedb-values/one-db-value.mapping.ts`:
  - `normalizeDecimalStorageValue` and `normalizeCanonicalIntegerValue` check the canonical value against `NUMERIC_MAX_INTEGER_DIGITS` (131,072) and `NUMERIC_MAX_FRACTION_DIGITS` (16,383). The canonical value has no leading zeros and no trailing zeros in its fraction, as PostgreSQL stores it, so those do not count.
  - `withoutTrailingZeros` strips a fraction's trailing zeros with a scan instead of `replace(/0+$/, '')`.
  - `integerDigitCount` counts an integer's digits without its sign and leading zeros, before `BigInt` parses it.
- `src/api/triples/triple-rdf-lexical-parsers.ts`: `parseCanonicalIntegerString` refuses a token with more digits than `numeric` holds before `BigInt` parses it. For `xsd:integer` it gives the mapping's message; the bounded types answer that the value does not fit their range.
- `tests/onedb-values/one-db-value.mapping.spec.ts`:
  - a decimal and an integer at and one past each limit;
  - the legacy `numeric` type;
  - leading and trailing zeros, which do not count;
  - a decimal with 200,000 fraction zeros before a 1, refused within a second, and an `xsd:integer` and `xsd:long` of four million digits, refused by the mapping and the parser within 200 ms.
- `tests/numeric-limits.e2e-spec.ts` (new):
  - a decimal with too many fraction digits (the steps of the issue), a decimal with too many integer digits, and an `xsd:integer` with too many digits;
  - each through `POST /triples`, both batch modes and a dry run of `POST /triples/transaction`, answering `400` with the limit and storing nothing;
  - a value at both limits, stored and read back as before;
  - a transaction commit with an oversized value, answering `400` as its dry run does;
  - a decimal with 200,000 fraction zeros before a 1, in a write and in a subject search, and an `xsd:integer` of 900,000 digits, each answering `400` within two seconds.
- `docs/api/api-layer.md`:
  - "Triple input" gives the limits;
  - the dry run of "Exact Replacement" no longer names the gap.
- README: the variable-length values are bounded by the request body limit, and an `xsd:decimal` or `xsd:integer` also by `numeric`'s limits.

## Verification

- The limits were measured on PostgreSQL 16:
  - 131,072 integer digits and 16,383 fraction digits are stored;
  - one more of either answers "value overflows numeric format".
- With `main`'s code the new e2e test reproduced the issue: the three cases answered `500`, and the value at the limits was stored.
- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 79 files, 932 tests, with `main` merged in.
- **Time before the check, on Node 22:**
  - Stripping the zeros of a fraction of 200,000 zeros before a 1 took 23.9 s with the regex and under a millisecond with the scan; through `POST /triples` and the subject search, which needs only `triples:read`, the request took about 24 s before the 400.
  - `BigInt` took 0.3 s to parse 900,000 digits and 0.6 s for four million, before `toString`.
- Each change below, applied alone to the mapping, makes tests of the mapping spec or the new e2e file fail:

  | Change | Failing tests |
  | --- | --- |
  | No limit for `xsd:integer` | 2 |
  | No limit for `xsd:decimal` | 3 |
  | The fraction limit one digit too strict (`>=`) | 2 |
  | The integer digits of a decimal not checked | 2 |
  | The digits counted on the raw input instead of the canonical value | 1 |
  | The trailing zeros stripped with `replace(/0+$/, '')` again | 3: the timing cases of the mapping, the write and the search |
  | The mapping parses the integer with `BigInt` before counting | 1: the timing case of the mapping |
  | The parser parses the integer with `BigInt` before counting | 1: the timing case of the mapping |

## Remarks

- The limits are those of PostgreSQL's unconstrained `numeric`, the column type of `dtDecimal` and `dtInteger`.
- **Own review:** one reviewer for correctness, edge cases and security, one for tests and documentation, and each finding then checked by a separate refuter. Confirmed and fixed:
  - the quadratic regex before the check. It is older than this change and lets a client that may only read hold the event loop; it is a linear scan now;
  - the cost of `BigInt` on a body-sized integer, now bounded by counting the digits first;
  - the README sentence that long values are limited only by the request body limit;
  - a commit refusing an oversized value, which was correct but untested, now has a test.
