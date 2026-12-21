# IRIs refuse the bidirectional formatting characters, and the seed fixtures follow the IRI grammar

## Summary

Issues [#238](https://github.com/SynArch-NL/HealthyData/issues/238) and [#245](https://github.com/SynArch-NL/HealthyData/issues/245), both about the IRI grammar of [ADR 0009](../architecture/adr-0009-subjects-and-predicates-are-iris.md).

- **#238.** RFC 3987 §4.1 does not allow the bidirectional formatting characters in an IRI: LRM and RLM (U+200E, U+200F) and LRE, RLE, PDF, LRO and RLO (U+202A to U+202E). ALM (U+061C) and the isolates LRI, RLI, FSI and PDI (U+2066 to U+2069), which Unicode added after RFC 3987, change the order in which an IRI is displayed in the same way; with the seven they are Unicode's `Bidi_Control` characters. The line and paragraph separators (U+2028, U+2029) break the line on which an IRI is displayed, and the paragraph separator ends the bidirectional embeddings before it. The owner decided to refuse those five too. The grammar took all fourteen, so `https://example.org/\u202E1-tneitap` was stored, and a consumer that showed it displayed it as if it ended in `patient-1`. The grammar now refuses them, in a new IRI and in an `xsd:anyURI` literal, on every write route and in a search value, with `400`. The `rdfTerm` of a stored IRI that holds one percent-encodes it as UTF-8 (`%E2%80%AE`), and so does the `path` of a validation report, as for the other characters that the grammar refuses. The listing query of `docs/operations/terms-outside-the-iri-rules.md` lists such values.
- **#245.** The seed fixtures write SQL past the API's parsers. A test now checks that every IRI, datatype IRI and `xsd:anyURI` literal they store follows the grammar, with the parsers of `src/domain/lexical/uri.ts`. They do today.

## Changes included

- `src/domain/lexical/uri.ts`: the refused characters are four regular expressions, joined into the one rule: whitespace, the controls and what Turtle's IRIREF refuses; the bidirectional formatting characters (`BIDI_FORMATTING`); the line and paragraph separators (`SEPARATORS`); and a stray `%`. The message of a refusal names both. `percentEncodeRefused`, which `rdfTerm` and the paths of a validation report use, follows from the same rule.
- `docs/operations/terms-outside-the-iri-rules.md`: the three regular expressions of the second query refuse the same characters.
- ADR 0009, decision 2, names the characters and why RFC 3987 forbids them, and its consequences name the new refusal and the test of the fixtures; the status and the row in the decision index record the amendment. `docs/api/api-layer.md`, "IRIs, and where a literal may stand", names the characters, and says how a client displays an IRI (in a left-to-right embedding, with a percent-encoded bidirectional formatting character left encoded, as RFC 3987 asks), as right-to-left letters and percent-encodings can still change its order; the OpenAPI description of a `term` (`triples.contracts.ts`) names the bidirectional formatting characters and the separators beside the others it lists.
- `tests/domain/lexical/value-lexical.spec.ts`: each of the fourteen characters is refused, the characters next to them (U+061B, U+061D, U+200D, U+2010, U+2027, U+202F, U+2065, U+206A) are taken, and the percent-encoding of U+202E, U+061C and U+2028.
- `tests/domain/rdf/rdf-shared.spec.ts`: the `rdfTerm` of a stored IRI with these characters, an isolate among them, is one term that N3 parses.
- `tests/triple-input.e2e-spec.ts`: for each character, `POST /triples` answers `400` for a subject in the term style, a predicate in the legacy style, an IRI object in the structured style and an `xsd:anyURI` literal in the structured and term styles; a dry run of `POST /triples/transaction` does too.
- `tests/terms-outside-the-iri-rules.e2e-spec.ts`: the candidates that compare the SQL with the rule include each character from U+0600 to U+061F and from U+2000 to U+206F.
- `tests/seed-fixtures.e2e-spec.ts`: after the fixtures are applied, every value of `dtIri` and `literalDatatypes` is an absolute IRI, and every `xsd:anyURI` literal of `dtTypedLiteral` an IRI reference.

## Verification

- Before the change, on `main`, `isAbsoluteIri` took an IRI with each of the fourteen characters, and `POST /triples` stored one with `201`; a fixture whose IRI held a space passed every test.
- Each new test fails without its change: the unit tests and the API test with the rule of `main`; the comparison of the listing query with `uri.ts` when only one of them refuses the characters, also when only one of them refuses the isolates; the test of the fixtures when a fixture IRI holds a space, a tab, one of `<>"{}|^`, a backtick, a backslash, `%zz`, `%4x` or U+202E, or when a fixture stores the `xsd:anyURI` literal `a b` (and not for `../a`).
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` and `npm run check:mutations` pass.
- The independent review follows on the pull request.

## Remarks

- A client that sent an IRI with one of these characters now gets `400`; a value stored before stays, as ADR 0009, decision 4, says, and the listing query finds it.
- #238 left the isolates U+2066 to U+2069 open, as RFC 3987 predates them. The owner chose to refuse them: they reverse how an IRI is displayed as the other seven do, an identifier has no use for them, and HD's log escaping already treats them as characters that disguise text. The review found ALM and the two separators, which disguise a displayed IRI in the same way; the owner chose to refuse them as well, and to tell clients how to display an IRI. Other invisible characters that RFC 3987 allows or excludes (zero-width characters, tags, noncharacters) make two IRIs look alike without changing their order, and stay taken.
