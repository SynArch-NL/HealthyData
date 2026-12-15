# HD refuses strings that are not well-formed Unicode

## Summary

Issue [#176](https://github.com/SynArch-NL/HealthyData/issues/176). HD accepted strings with a lone surrogate, such as the JSON escape `"\uD800"`. PostgreSQL's driver encodes such a string as UTF-8 with U+FFFD in place of the surrogate, so HD stored another string than the one it was sent and validated. The request parsers now refuse a lone surrogate with `400`, naming the field, at the same places where they refuse U+0000: every part of a triple component in both input styles (term, value, datatype, language, and a quoted lexical form after its escapes), the subject search, the members of a legacy shape's `sh:in`, and the filter values of `GET /triples`.

## Changes included

- `src/api/triples/triple-rdf-term-parser.ts`: `assertNoNullCharacter` becomes `assertStorableText`, which also refuses a lone surrogate (a high surrogate without a low one after it, or a low one without a high one before it). It is a regular expression rather than `String.prototype.isWellFormed`, which the TypeScript library of the `ES2022` target does not declare; it is linear in the length of the string.
- `src/api/triples/triples.request-mapper.ts`: the filter values of the query use the same check.
- `tests/triple-input.e2e-spec.ts`: a lone surrogate in every part of a component, also escaped inside a quoted term, answers `400` naming the field on `POST /triples`, `POST /triples/batch` (where a best-effort batch fails only that item) and the dry run of `POST /triples/transaction`, and in the subject search; well-formed text with characters above U+FFFF and U+FFFD itself is stored.
- `tests/triples.request-mapper.spec.ts`: the filter values of the query (a URL cannot carry a lone surrogate in UTF-8, so this is a unit test).
- `tests/dry-run-stored-terms.e2e-spec.ts`: the dry run with a lone surrogate in the subject IRI now answers `400` instead of being hashed as stored. The planning tests with a lone surrogate build their input below the API, so the planner stays covered for a caller there.
- `docs/api/api-layer.md`: "DTO validation" and "Large values and characters outside the BMP".

## Verification

- With the surrogate check switched off, 11 of the tests fail; with it they pass.
- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite.

## Remarks

- Own review (one reviewer per lens: correctness and edge cases, security, tests and documentation; each finding then checked against the code): the best-effort batch was not tested, now it is. It stays that the legacy shape route checks only its `sh:in` members: its `class`, `path`, `datatype` and `targetClass` are not stored but looked up, so a lone surrogate there can at most match a stored value with U+FFFD. That route is outside the scope of #176, and the legacy layer is to be removed (#139).

- The stale hash of the issue's steps was already fixed: the dry run hashed the subject as stored since the work on #121 and #122, and answered `409`. What stayed was that HD stored another string than it was sent; that is what this change closes.
- Values with U+FFFD that were stored before this change stay as they are; the planner's handling of a lone surrogate (`asStoredText` in `value-read.service.ts`) stays for callers below the API.
