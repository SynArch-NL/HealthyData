# ADR 0009: Subjects and predicates are IRIs, and an IRI follows the IRI grammar

- Status: accepted (2026-11-24; completed 2026-12-18; built 2026-12-19)
- Date: 2026-12-19
- Related: [ADR 0002](adr-0002-one-table-per-rdf-term-kind.md) (the table of a value decides its term kind), [`docs/operations/terms-outside-the-iri-rules.md`](../operations/terms-outside-the-iri-rules.md), `src/domain/lexical/uri.ts`, [#123](https://github.com/SynArch-NL/HealthyData/issues/123), [#124](https://github.com/SynArch-NL/HealthyData/issues/124)

## Context

Two rules about RDF terms were implied by the code and recorded nowhere, and the code held neither of them consistently.

**Literals as subject and predicate.** The API's parser refused a language-tagged subject or predicate, and nothing else: `POST /triples` stored the subject `{ "type": "string", "value": "abc" }` and the predicate `{ "term": "5" }`. RDF 1.1 allows a literal only as the object. The validator, incremental validation and the state hash of a transaction had to tell such a subject from an IRI of the same spelling ([#124](https://github.com/SynArch-NL/HealthyData/issues/124)).

**What an IRI is.** An IRI was what the WHATWG URL parser accepts, stored as it was sent. That parser takes `Note: hi`, `http://a/> <http://evil/` and values with a line break, and `rdfTerm` returned them between `<` and `>` unescaped: a consumer that put `rdfTerm` into Turtle or SPARQL could be injected by any writer. The same parser refused relative `xsd:anyURI` values, which XSD allows, and hosts such as `http://a.1`.

## Decision

1. **The subject and the predicate of a triple are IRIs; only the object can be a literal.** `TripleService` enforces this once, for every write and dry run, by the table that would hold the term: a subject or predicate that does not go to `dtIri` answers `400`. In a best-effort batch only that item fails. Reads and searches are not restricted.
2. **An IRI follows the IRI grammar.** It holds no whitespace or other control character (U+0000 to U+0020, U+007F to U+009F), none of `<>"{}|^`, the backtick or the backslash, and a `%` only where it starts a percent-encoding. These are the characters that the IRIREF of Turtle and N-Triples refuses, the C1 controls, and a stray `%`. RFC 3987's further limits, such as its bidirectional formatting characters ([#238](https://github.com/SynArch-NL/HealthyData/issues/238)), are not checked. An IRI as subject, predicate or object, and the datatype IRI of a literal, is absolute: it starts with a scheme (`[A-Za-z][A-Za-z0-9+.-]*:`). The authority and the path are not parsed further, so `http://a.1` and `http://[fe80::1%25eth0]` are IRIs. `src/domain/lexical/uri.ts` holds the rule, and the API and the storage mapping both use it. A lone surrogate is refused by the API as in any text, and stays outside this rule ([#176](https://github.com/SynArch-NL/HealthyData/issues/176)).
3. **An `xsd:anyURI` literal may be relative**, as XSD allows (`../a`, `#x`), and empty. It follows the same grammar otherwise.
4. **What is stored stays.** Triples and values that these rules refuse, written by an older HD or by SQL outside the API, stay readable and can be deleted. The schema file does not refuse a database that holds them. `docs/operations/terms-outside-the-iri-rules.md` lists them with two queries, so that whoever owns the data can handle them. The `rdfTerm` of an IRI percent-encodes each character that the grammar refuses as UTF-8, and a stray `%` as `%25`, so a stored `>` or line break cannot end the term. A `\u` escape would not do: SPARQL 1.1 undoes it before it parses a query. The term is then another IRI than the stored one, which `rawValue` keeps.

## Consequences

- Input that HD took before and refuses now: a literal subject or predicate; an IRI with whitespace (`Note: hi`), a control character, one of `<>"{}|^`, the backtick or the backslash, or a `%` without two hexadecimal digits after it. Input that HD refused before and takes now: a relative or empty `xsd:anyURI`; an IRI whose host or port a URL parser refuses (`http://a.1`, `https://example.org:abc`).
- A literal without a datatype whose value is an absolute IRI still answers `400` and asks for an explicit type, by the new rule in both directions. `Note: hi`, `https://example.org/x y` and `…/{id}` are no longer absolute IRIs and are stored as `xsd:string`; `http:`, `http://` and `http://a.1` now are, and answer `400`.
- A stored IRI outside the grammar cannot be a search value: `subjectType=uri&subjectValue=…` and a pattern of `POST /triples/subjects/search` answer `400`. One that is outside the grammar only by whitespace at its ends is trimmed, as all input is, and the search looks for the trimmed IRI. It is found by its `valueListId`. The owner decided on 2026-12-19 that this stays so ([#239](https://github.com/SynArch-NL/HealthyData/issues/239)): a search value follows the rules of input, and HD keeps no second lookup path for values that only an older HD or SQL outside the API could have stored, so that legacy values weigh on the code as little as possible. New installations are to store only IRIs that follow the grammar, their first installation included: the API refuses others, and the seed fixtures, which are SQL past the API, must follow the grammar too ([#245](https://github.com/SynArch-NL/HealthyData/issues/245) checks them).
- The validator still reads stored literal subjects and predicates, in both validation modes, and tells them from IRIs of the same spelling (#124), so that a stored dataset is judged as it is.
- The `rdfTerm` of an IRI that follows the grammar does not change.
- The IRIs that HD's consumers write were checked against the grammar before it was enforced, and none of them writes a literal subject or predicate.

## Options considered

- **Literals in every position** (generalized RDF), with every reader comparing kind, value, datatype and language. It keeps a capability that no document or consumer asks for, and the validator would have to compare by kind wherever it compares subjects.
- **The URL parser's rule, with escaping on output only.** The output would be safe to embed, but HD would go on storing text with whitespace and line breaks as IRIs, which no RDF tool reads back as the same IRI, and refusing relative `xsd:anyURI` values.
- **Refusing a database that holds such rows**, or converting them in the schema file. Only the owner of the data can say what a literal subject meant, and a conversion would change identities that consumers may hold.
