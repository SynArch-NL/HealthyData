# Language tags: review fixes

## Summary

Codex's review of the rebuilt #41 (`2c83535`) found one P2: the language-tag check implemented the ABNF of RFC 5646 but not its well-formedness rule in section 2.2.9, so `de-1901-1901` (a repeated variant) and `en-a-foo-A-bar` (a repeated extension singleton, compared case-insensitively) passed as well-formed and could be stored. This commit refuses them.

## Changes included

- `src/domain/rdf/rdf-language-tag.ts`: after the syntax check, `normalizeLanguageTag` splits the lower-cased tag and refuses a variant subtag (5 to 8 alphanumerics, or a digit and 3 alphanumerics, after the language subtag and before the first singleton) or an extension singleton (a one-character subtag before the private use `x`) that occurs twice. The private use part has no such rule, so `x-a-a` stays well-formed.
- `tests/domain/rdf/rdf-language-tag.spec.ts`: distinct variants and singletons are accepted (`de-1901-1996`, `en-a-foo-b-bar`, `x-a-a`, `en-x-a-a`); the repeats are refused in both cases (`de-1901-1901`, `de-1901-1996-1901`, `en-a-foo-a-bar`, `en-a-foo-A-bar`, `en-A-foo-a-bar-x-y`). `tests/triples.request-mapper.spec.ts`: a repeated variant through the Turtle-like term and a repeated singleton through the structured input answer `400` with the tag named.

## Verification

- `npx vitest run tests/domain/rdf/rdf-language-tag.spec.ts tests/triples.request-mapper.spec.ts`: 73 tests pass; the full suite in the pull request's CI.

## Remarks

- The mapping (`one-db-value.mapping.ts`) and the parser share this helper, so a malformed tag is refused on both paths.
- The three migration findings on #42 are fixed there; this branch takes them over by merging `feat/term-kind-tables`.
