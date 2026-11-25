# A float beyond the float range answers 400 instead of being stored as infinity

## Summary

Issue [#182](https://github.com/SynArch-NL/HealthyData/issues/182). HD stores finite floats only: `"INF"^^xsd:float` answers `400`. The API parser and the storage mapping checked that the parsed double was finite before it was rounded to a 32-bit float, so `"1e39"^^xsd:float` passed and was stored as a `real` infinity. It read back as `"Infinity"`, which is not an XSD lexical form:
- the write answer showed `rawValue: null`;
- a shape with `sh:datatype xsd:float` refused HD's own value.

Both checks now judge the rounded value, so a float beyond the float range answers `400` like `INF`, through every write route and in a dry run. On the owner's decision, a float or double that an earlier version stored as infinity reads back as `INF` or `-INF`, the canonical XSD form. The decision index records it.

## Changes included

- `src/api/triples/triple-rdf-lexical-parsers.ts`: the finiteness check of an `xsd:float` applies to its 32-bit value, for a JSON number and for a lexical form. The messages are those of `INF`.
- `src/infrastructure/onedb-values/one-db-value.mapping.ts`: the storage mapping refuses a float whose 32-bit value is not finite, as a second line.
- `src/infrastructure/onedb-values/value-read.service.ts`: `normalizeFloatingPointReadValue` reads a stored infinite `real` or `double precision` as `INF` or `-INF`.
- Tests:
  - `tests/float-range.e2e-spec.ts` (new): `1e39` and `-1e39` in the term style, `3.5e38` in the legacy style and the JSON number `1e39`, each through `POST /triples`, both batch modes and a dry run, answering `400` and storing nothing. The largest float is stored as before. A stored infinity and minus infinity read back as `INF` and `-INF`, in `rawValue` and `rdfTerm`, and pass `sh:datatype xsd:float` in an audit.
  - `tests/onedb-values/one-db-value.mapping.spec.ts`: the mapping refuses those floats and keeps the largest one; a double of `1e39` is unaffected.
  - `tests/onedb-values/value-read.service.spec.ts`: the read-back of infinite and finite floats and doubles.
  - `tests/literal-nodes.e2e-spec.ts`: the test of a literal subject that the reader cannot look up wrote `1e39` as a float subject, which is now refused. It now makes the stored subject infinite through SQL, as an earlier version left it, and still checks the transaction's fallback for the state hash.
- Documentation:
  - `docs/api/api-layer.md`: "Floating-point values";
  - `docs/architecture/README.md`: the decision;
  - `docs/architecture/incremental-validation.md`: the sentence on such a float, which now reads back as `INF`.

## Verification

- With `main`'s code the new e2e test reproduced the issue: `1e39` was stored and read back as `"Infinity"` with `rawValue: null`.
- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 79 files, 913 tests.
- Each change below, applied alone, makes tests fail:

  | Change | Failing tests |
  | --- | --- |
  | The parser checks the double, not its 32-bit value | 4: the e2e cases, which then get the mapping's message |
  | The mapping checks the double, not its 32-bit value | 1: the mapping spec; through the API the parser refuses first |
  | A stored infinity read as before | 6: the read-back cases of the e2e and unit tests |
  | The transaction's hash does not fall back for an unreadable literal subject | the adapted case in `tests/literal-nodes.e2e-spec.ts` |

## Remarks

- `INF` still has no form that the storage mapping writes, so incremental validation cannot look such a stored literal up by its value: a write that reaches it validates in full, as `docs/architecture/incremental-validation.md` says.
- A stored `NaN`, which only SQL outside the API can write, reads back as before.
- The own review is still to come.
