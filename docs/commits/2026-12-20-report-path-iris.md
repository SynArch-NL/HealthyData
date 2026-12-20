# The IRIs of a report's path stay one term each

## Summary

An HD from before ADR 0009 can have stored a predicate IRI with a character that the IRI grammar now refuses, such as a `>` or a space. The `path` of a validation report wrote such an IRI between `<` and `>` as it was stored, so its `>` ended the term and the rest of the IRI extended the path: a consumer that put the path into SPARQL could be injected by whoever wrote the IRI ([#237](https://github.com/SynArch-NL/HealthyData/issues/237)). Each IRI of the path is now percent-encoded as the `rdfTerm` of an IRI is (ADR 0009, decision 4), in every form of the path, the bare IRI of a predicate path included. A path of IRIs that follow the grammar, which are all that the triple routes take, is unchanged. The legacy JSON shape of `POST /validation/subjects/:subjectValueListId` takes any string as its `path`: one with a character that the grammar refuses now comes back encoded, where it came back as sent (`https://example.org/a b` gives `https://example.org/a%20b`).

By the owner's decision of 2026-12-20 on the issue, the rest of #237's scope was dropped: since #145, writes to the triples outside the API are not supported, so the `rdfTerm` of a typed literal or a language tag written that way stays as it is. This change does only the path.

The path of a predicate IRI that holds one of the characters below, `http://a/x` followed by the character and `y`, before and after, here for an inverse path:

| Character | Before | After |
| --- | --- | --- |
| `>` | `^<http://a/x>y>` | `^<http://a/x%3Ey>` |
| a space | `^<http://a/x y>` | `^<http://a/x%20y>` |
| `\|` | `^<http://a/x\|y>` | `^<http://a/x%7Cy>` |
| `/` | `^<http://a/x/y>` | unchanged |
| `^` | `^<http://a/x^y>` | `^<http://a/x%5Ey>` |
| `)` | `^<http://a/x)y>` | unchanged |

The other forms (`<p>*`, `<p>+`, `<p>?`, `(<p>|<q>)`, a sequence joined by `/`) encode each IRI the same way, and the bare IRI of a predicate path is encoded without the angle brackets: `http://a/x>y` becomes `http://a/x%3Ey`. A `/` and a `)` are characters of an IRI, which the API takes; between `<` and `>` they are part of the IRI and cannot end it, so they stay.

## Changes included

- `src/validation/shacl/worker/report.ts`: `pathText` percent-encodes each IRI with `percentEncodeRefused` (`src/domain/lexical/uri.ts`), the encoding of `iriTerm`. The worker imports it from there and not from `src/domain/rdf/rdf-term-renderer.ts`, which imports the datatype registry. The order of a report's results, which sorts by the path text, follows the encoded text, the same in full and incremental validation.
- `tests/source-rules.spec.ts`: the validation process now loads `src/domain/lexical/uri.ts` and `src/domain/invalid-value.error.ts`, the error class it imports; the load list names them.
- `tests/validation/report-contract.spec.ts`: "the path of a result" checks every form of the path with a stored IRI that holds a `>`, a space, a `|`, a `/`, a `^` and a `)`, and with an IRI that the API takes (with `(`, `)`, `/`, `*`, `+`, `?` and a percent-encoding), which keeps its text.
- `tests/report-contract.e2e-spec.ts`: a shape with a predicate path and a sequence is written through the API, its predicate IRI is then changed as the database owner (`asRole('onedb_owner', …)`) to one with `>`, `|`, `^`, `<` and a space, as an older HD could have stored it, and the audit's report gives both paths encoded, in both validation modes.
- Documents: `docs/api/api-layer.md` ("Validation reports", the `path` field), ADR 0009 (decision 4, a consequence, the status) and its row in the decision index.

## Verification

- The full check: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 2,004 of 2,005 tests passed, 115 files; `npm run check:mutations`: 16 of 16 mutations rejected. The one failure, the COMMIT test of `tests/db/bounded-waits.e2e-spec.ts`, came from the test database, on which another change had revoked `TEMPORARY` from PUBLIC; on a fresh test database the file passes, 13 of 13.
- **The tests fail without the change.** With `report.ts` of `main`, the seven cases of the unit test with a refused character fail, and so does the e2e test in both validation modes; the two cases with an IRI that the API takes pass, as they should. With `encodeURI` in place of `percentEncodeRefused`, which encodes the `%` of a percent-encoding again, those two fail. Without the two new modules in the load list, the load-list test of `tests/source-rules.spec.ts` fails.
- Own review on the pull request (three reviewers, for correctness, security and documents, and tests, and a refuter): one P2 (the owner's narrowing recorded as a row of the decision index) and six P3s, all fixed; one finding refuted (the OpenAPI description of `path`).

## Remarks

- **The bare IRI of a predicate path is encoded too.** The report contract makes it the IRI of the predicate, without angle brackets. A consumer that uses the path in SPARQL wraps it in `<` and `>`, and a raw `>` would end the term there; encoded, it is the same text as the predicate's `rdfTerm` between the brackets, as in the other forms. Like that `rdfTerm`, it is then another IRI than the stored one: a stored `http://a/>` and a stored `http://a/%3E` give the same path. The other IRIs of a result (`shapeId`, `focusNode`, `expectedClass`) are not terms and are left as stored.
- **The encoding's place.** `percentEncodeRefused` already had a small file of its own, `src/domain/lexical/uri.ts`, which imports only `InvalidValueError`; the worker imports it there rather than a new file of `src/domain/rdf/`, and `iriTerm` stays where it is.
