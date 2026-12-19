# One parse per literal datatype, and the input styles agree

## Summary

This is the first part of [#140](https://github.com/SynArch-NL/HealthyData/issues/140).

A value of a triple has three input styles: the legacy `{type, value}`, the term (`"…"^^xsd:…`) and the structured `{termType, value, datatype}`. Each had parsers of its own, and the storage mapping checked the lexical form a second time with patterns and ranges of its own. The styles disagreed: the legacy `boolean` took `TRUE` and refused `1`, which the other styles did the other way round; `"0x1F"` was the double `31` in every style, because JavaScript's `Number()` decided; and a structured literal without a datatype that looked like a boolean, a number, a date, a time, a dateTime or an IRI answered `400`, where the term style stored the same text as an `xsd:string`.

Now a registry in `src/domain/datatypes/literal-datatypes.ts` has one row per literal datatype with a table of its own. A row holds the legacy names, the prefixed name and the IRI, the storage (`dataTypeId`, table, column type), a `parse` of an XSD lexical form, the handling of a legacy JSON number or boolean, and the canonical form. `xsd:anyURI`, IRIs and `rdf:langString` stand beside the rows. Every input path parses a literal with `parseLiteralValue`: the three styles, the semantic filters of `GET /triples`, the `sh:in` values of the legacy JSON shapes, and the validator's lookup of a stored literal (`literalStorageInput`). The storage mapping trusts its typed input and converts only what its column takes in another form. The lexical forms are declared once, in `src/domain/datatypes/lexical-patterns.ts`.

### Decisions

The owner decided on 2026-12-19, on #140:

1. **A literal without a datatype is an `xsd:string`, whatever it looks like.** The refusal of look-alikes goes, in the structured style, where it was. Its reason, that a stored string could be read as another type, went with ADR 0002. This pull request applies it to a literal that looks like an IRI too, which ADR 0009 refused for the same reason; ADR 0009 is amended. A JSON boolean or JSON integer without a datatype is still an `xsd:boolean` or `xsd:integer`, and another JSON number still answers `400`.
2. **An `xsd:boolean` is `true`, `false`, `1` or `0`**, case-sensitive after XSD's whitespace collapse, in every style and in `objectType=boolean&objectValue=…`, and is stored as `true` or `false`. The legacy `boolean` gains `1` and `0`, loses `TRUE` and `True`, and still takes a JSON boolean.
3. **A number takes the XSD lexical forms of its datatype only.** `Number()` no longer decides: `"0x1F"` as `xsd:double` or `xsd:float` answers `400` in every style. A legacy JSON number is valid where its value fits the datatype. For `decimal`, a JSON number that JavaScript writes with an exponent, such as `0.0000001`, answers `400` as before, now from the parse, before the transaction. `INF`, `-INF` and `NaN` stay refused (#182).

## Changes included

- **`src/domain/datatypes/lexical-patterns.ts` (new):** the lexical form of each datatype, and XSD's whitespace collapse. The `xsd:decimal` form now takes `1.`, as XSD does, and the floating-point form is the decimal form with an exponent.
- **`src/domain/datatypes/literal-datatypes.ts` (new):** the registry, its lookups by legacy name, prefixed name and IRI, and `parseLiteralValue`. An integer is a JavaScript number when it is a safe integer and a string of its canonical digits otherwise; a decimal is its canonical string; a double or float is a finite number; a dateTime is its canonical form in UTC; a time drops the trailing zeros of its fraction; a hexBinary is in upper case.
- **`src/domain/lexical/xsd-lexical-parsers.ts`:** removed; the registry holds its parsers. `date-time.ts` loses the look-alike check and the storage form of a dateTime, and takes the dateTime pattern of `lexical-patterns.ts`.
- **`src/api/triples/triple-rdf-term-parser.ts`:** each style parses a literal through its row. The legacy style is `parseLegacyComponent`, which the semantic filters of `GET /triples` use too.
- **`src/infrastructure/onedb-values`:** `ValueStorageInput` holds the parsed value (a `short` is a number, a `decimal` a string, a `dateTime` the canonical UTC form), and `resolveOneDbWriteMapping` checks no pattern or range: it writes a `long` or an `integer` as a string, rounds a float to 32 bits, turns a dateTime into the form of a `timestamp` and a hexBinary into bytes. `value-read.service.ts` takes the time pattern from `lexical-patterns.ts`.
- **`src/infrastructure/onedb-triples/triple.service.ts`:** `toStoredValueInput` passes the parsed value on as it is.
- **`src/validation/shacl/core-dataset.ts`:** `literalStorageInput` parses a stored literal with its row, so a lookup uses the value a write stores; a form the parse refuses, such as `INF` or a dateTime after 9999, is an `UnreadableNode`, as before. `shape.repository.ts` takes the integer pattern from `lexical-patterns.ts`.
- **`src/domain/rdf/rdf-term-semantics.ts`:** `defaultRdfSemanticsForDatatype`, which nothing uses any more, is removed.
- **Tests, new:**
  - `tests/domain/datatypes/literal-datatypes.spec.ts`: every row, its canonical form, which parses back to the same value, the whitespace collapse, the three decisions, the ranges and calendars, and the limits of PostgreSQL's `numeric` in linear time (moved from the mapping's spec).
  - `tests/input-styles.spec.ts`: a table of cases, each run through the legacy, term and structured style of `parseTripleBodyComponent` and the storage mapping, expecting one stored table and value, or `400` in all three; and the same through the `objectValue` filter for each case with a string value.
  - `tests/input-styles.e2e-spec.ts`: a handful of the cases through `POST /triples`, with status and stored term, and the boolean filter of `GET /triples`.
  - `tests/source-rules.spec.ts`: a lexical form of `lexical-patterns.ts` that occurs in another regular expression, string or template of `src/` fails it (`patternCopies` in `tests/source-rules.helper.ts`), with a sample that shows such copies are found.
- **Tests that asserted the old behaviour, updated:**
  - `tests/triples.request-mapper.spec.ts`: the structured `"2"`, `"2026-04-15"`, `urn:a`, `http://a.1`, `http:` and `x:y:z` were refused as look-alikes and are strings now; the best-effort batch fails an item with an invalid `xsd:time` instead of a look-alike; the legacy boolean `yes` and `''` get the new message, and `TRUE` is refused.
  - `tests/triples-api.e2e-spec.ts`: the two batch tests fail an item with an invalid `xsd:time` instead of the look-alike `13:45:00`, and the structured `13:45:00` is stored as an `xsd:string`.
  - `tests/numeric-limits.e2e-spec.ts`: the messages of the limits name the field.
  - `tests/onedb-values/one-db-value.mapping.spec.ts`, `tests/onedb-values/value-storage.service.spec.ts`, `tests/onedb-values.e2e-spec.ts`, `tests/batch-value-identity.e2e-spec.ts` and `tests/literal-nodes.e2e-spec.ts` give the storage mapping parsed values; the mapping's spec checks that every row's parsed value lands in its table. `tests/validation/literal-nodes.spec.ts` expects the parsed value of a stored literal and refuses `INF`, `0x1F`, `TRUE` and a dateTime after 9999. `tests/domain/lexical/value-lexical.spec.ts` and `tests/domain/rdf/rdf-shared.spec.ts` lose the removed helpers.
- **Documents:** the README ("Mapping"), `docs/api/api-layer.md` ("Triple input", "Query input", the dry run), AGENTS.md ("Layers", and the rule that the lexical forms are declared once), `docs/architecture/incremental-validation.md` ("Lookup"), ADR 0009 (amended), and three rows in the decision index. No OpenAPI description stated a rule that changes, so the OpenAPI document does not change.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 1,860 tests passed, 109 files.
- `npm run check:mutations`: 14 of 14 mutations rejected.
- The new tests of the input styles, run against the code before this change, fail for every case that changed: 25 of 70 unit cases and 11 of 17 cases through HTTP. The rule of the lexical forms fails when the integer pattern is copied back into `shape.repository.ts`.
- A probe of 58 inputs through `POST /triples` and `GET /triples`, before and after, differs only in the decisions above and the cases listed under Remarks.
- Review: the independent review of "Review before a pull request is ready" follows before the pull request is marked ready.

## Remarks

- **What else changes for a client.** Besides the decisions above:
  - a value of a datatype other than `xsd:string` collapses XSD's whitespace only (tab, line feed, carriage return, space), where JavaScript's `trim()` removed any whitespace at its ends: an integer or dateTime with a no-break space at an end answered `201` and answers `400` now;
  - the decimal `1.` is stored as `1`, in the body and in the filter, where it answered `400`;
  - messages: an invalid boolean, also `yes`, `''` and a term with `TRUE`, says `must be a valid xsd:boolean lexical form: true, false, 1 or 0`; the limits of `numeric` name the field (`object must be an xsd:decimal of at most …`); a decimal JSON number with an exponent says `must be a JSON number that JavaScript writes without an exponent, not 1e-7; send such a decimal as a string lexical form`.
- **Part 2** (`Closes #140`) derives from the registry what is still kept by hand: `TRIPLE_RAW_DATATYPES`, `SUPPORTED_RDF_LITERAL_DATATYPES`, `OneDbDataTypeName`, `ONE_DB_VALUE_MAPPINGS`, `VALUE_COLUMN_TYPES`, the `is…ValueInput` guards, the Swagger enums, the `TRUNCATE` list of the tests and the README's table. It adds a test with a fictitious datatype, a check of the `dataTypes` catalog of the schema file against the registry, prefix expansion, and the label that `rdf-term-semantics.ts` gives a typed literal of an unknown datatype. Until then `tests/domain/datatypes/literal-datatypes.spec.ts` checks that the registry and `ONE_DB_VALUE_MAPPINGS` name the same tables.
- **Not changed:** a stored `dtDateTime` value with more than three fraction digits still reads as the term of another value and is not found by it ("Lookup" in `incremental-validation.md`): the parse gives the value a write stores, to the millisecond.
