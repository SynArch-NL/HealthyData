# API Layer Description

This document describes the public API layer of Trilibre (HD). It is the one place of the API contract: the routes and the scope each one requires, the input and response conventions, the write, batch and transaction behaviour, validation and its reports, the error codes and statuses, the limits a client meets, and authentication as a client sees it. It is intended as a technical starting point for other projects that want to connect to this backend or reuse the same setup.

For the position of the core API within the overall architecture, [docs/architecture/core-api-boundaries.md](../architecture/core-api-boundaries.md) remains authoritative. This document zooms in on the HTTP layer, the contracts, the request flow and the integration agreements for consuming software. The [glossary](#glossary) at its end defines the names that the documents use.

## Role Of This Document

| Document | Purpose |
| --- | --- |
| `README.md` | entry point: what HD is, setup and development, the configuration (every setting), running HD and the Docker stack, and pointers to the other documents |
| `docs/api/api-layer.md` | the API contract, for software development and integration: the one description of it beside the OpenAPI document |
| `docs/architecture/core-api-boundaries.md` | architectural boundaries: what does and does not belong in the generic core API, and the OneDB tables in use |

A change of API behavior changes this document; a new or changed setting, or a change of the setup, changes the README.

## Purpose Of The API Layer

The API layer offers a generic HTTP shell on top of the internal triple and validation logic. The layer:

- publishes stable HTTP routes
- validates request input early
- translates input into internal use-case input
- keeps HTTP details out of repository and storage code
- returns responses in a uniform contract shape

The API layer is explicitly not the place where domain-specific screen models, datasets or workflow endpoints arise. The public contracts stay semantically neutral and revolve around triples, typed values and shape validation.

## Place In The Codebase

The API layer lives in [`src/api`](../../src/api/) and is split per endpoint family:

- [`src/api/health`](../../src/api/health/) for technical availability
- [`src/api/triples`](../../src/api/triples/) for generic triple write/read contracts
- [`src/api/validation`](../../src/api/validation/) for SHACL validation capabilities, the dataset audit and the legacy subject validation and shape inspection

From top to bottom the structure is:

| Layer | Responsibility | Main location |
| --- | --- | --- |
| HTTP API | routes, DTOs, Swagger decorators, request mapping | `src/api/**` |
| Orchestration | triple writes and reads (`TripleService`), SHACL validation (`CoreValidationService`), health | `src/infrastructure/onedb-triples`, `src/validation/shacl`, `src/application/services` |
| Infrastructure | SQL, database transactions, OneDB repositories, value storage | `src/infrastructure/**` |

## Modules And Routing

The root module imports three API modules through [`src/app.module.ts`](../../src/app.module.ts):

- `HealthModule`
- `TriplesModule`
- `ValidationApiModule`

next to `ConfigModule` (the configuration, [`src/config`](../../src/config/)), `AuthModule` (the global guard and interceptors, registered by [`src/auth`](../../src/auth/)) and `TlsModule` (the listener's certificate, [`src/infrastructure/tls`](../../src/infrastructure/tls/)).

Route groups and the scope each one requires (see [Authentication, scopes and TLS](#authentication-scopes-and-tls)):

| Route group | Purpose | Scope |
| --- | --- | --- |
| `GET /health` | simple health check of the service | public |
| `GET /docs`, `GET /docs/openapi.json` | Swagger UI and OpenAPI document | public |
| `POST /triples` | generic storage of a single triple | `triples:write` (+ `shapes:write` for shape triples) |
| `POST /triples/batch` | batch write, with `all-or-nothing` or `best-effort` | `triples:write` (+ `shapes:write` for shape triples) |
| `POST /triples/transaction` | deleting and inserting exact triples atomically, with a dry run and an optimistic state hash | `triples:transaction` (+ `shapes:write` for shape triples) |
| `GET /triples` | generic query on triples through IDs, semantic filters and pagination | `triples:read` |
| `GET /triples/:tripleId` | reading a specific triple | `triples:read` |
| `GET /triples/subjects/:subjectValueListId` | expanded triples for exactly one subject | `triples:read` |
| `GET /triples/subjects/:subjectValueListId/predicates/:predicateValueListId` | expanded triples for exactly one subject-predicate combination | `triples:read` |
| `POST /triples/subjects/search` | subjects that match all given predicate/object patterns, each with its complete expanded graph | `triples:read` |
| `GET /validation/capabilities` | validation engine, profile, `incrementalValidation`, runtime limits and whether the stored shapes validate incrementally | `validation:read` |
| `POST /validation/dataset` | full, non-mutating SHACL audit of the stored dataset | `validation:audit` |
| `POST /validation/subjects/:subjectValueListId` | legacy: validating a subject against a JSON shape in the request | `validation:audit` |
| `POST /validation/subjects/:subjectValueListId/resolved` | legacy: the results of a full validation for one subject | `validation:audit` |
| `GET /validation/subjects/:subjectValueListId/shapes` | legacy: summaries of the stored shapes that target a subject; with `includeGraph=true` also the subject's triples and the stored shape triples | `validation:read`, and `triples:read` with `includeGraph=true` |


## Request Flow

Every request broadly goes through the same chain:

1. TLS termination by HD itself (`TLS_MODE=required`), then routing to a controller in `src/api/**`.
2. Authentication before the body is parsed: a Fastify `onRequest` hook answers `401` to a request without valid credentials, except on public routes.
3. The body parsed within `HTTP_BODY_LIMIT_BYTES` (`413`), and its depth, its numbers of JSON values and of objects and arrays against those its route takes, and the members of its objects checked (`400`, [Limits of a request](#limits-of-a-request)).
4. The global guard, which authenticates the client of the request and checks the scope of the route (`403`) and the `x-on-behalf-of` header (`400`).
5. A body that is itself an array refused, the arrays of the body counted against their maxima, and the fields that its DTO declares as objects checked for an array ([Limits of a request](#limits-of-a-request)), before their items are validated.
6. DTO validation through the global `ValidationPipe`.
7. Any conversion of HTTP input into internal input models in a request mapper.
8. Orchestration in a service, which checks `shapes:write` for writes that touch shapes.
9. Persistent reads/writes through infrastructure services and repositories; a transaction names the client in PostgreSQL.
10. Serialization to response DTOs, and the audit line of a write.
11. Uniform error translation through the global exception filter.

In concrete terms:

- controllers deal with HTTP behavior, not with SQL
- request mappers handle API-specific input variants
- services guard transactions, validation and consistent read-back
- repositories and storage services know the OneDB schema

## Input Conventions

### Triple input

The triple API supports two input forms side by side:

1. Legacy fields: `type` + `value`
2. RDF-oriented input: `term`, or `termType` + optionally `datatype` or `language`

Legacy example:

```json
{
  "subject": { "type": "uri", "value": "https://example.org/Patient/55" },
  "predicate": { "type": "uri", "value": "https://example.org/openEHR/value" },
  "object": { "type": "boolean", "value": true }
}
```

More RDF-oriented example:

```json
{
  "subject": { "term": "<https://example.org/Observation/77>" },
  "predicate": { "term": "<https://example.org/openEHR/value>" },
  "object": { "term": "\"13:45:00\"^^xsd:time" }
}
```

The API layer normalizes both forms into an internal `TripleCreateInput`, so the underlying services do not need to know which HTTP form the client used. Every form parses a literal with the same parse of its datatype, so a value gives the same stored value in each form, or `400` in each (decided on 2026-12-19, [#140](https://github.com/SynArch-NL/HealthyData/issues/140)):

| Form | A literal is |
| --- | --- |
| `{ "type": "<legacy type>", "value": … }` | The datatype that `type` names (`numeric` is `xsd:decimal`; `uri` is an IRI), with the lexical form of that datatype as a string. A JSON boolean is valid for `boolean`, and a JSON number for a numeric type where its value fits the datatype and JavaScript holds it exactly (for an integer type, an integer at most 2^53 − 1 in magnitude). |
| `{ "term": "…" }` | `"…"^^datatype` with the datatype as a prefixed name or an IRI in `<…>`, `"…"@tag`, or `"…"` for an `xsd:string`. A bare `true` or `false` is an `xsd:boolean` and a bare whole number such as `42` an `xsd:integer`; another bare number, such as `1.5`, answers `400`. |
| `{ "termType": "literal", "value": …, "datatype": … }` | The datatype that `datatype` names, with its lexical form as `value`. Without a datatype, a string `value` is an `xsd:string`, a JSON boolean an `xsd:boolean` and a JSON integer an `xsd:integer`; another JSON number answers `400`. |

- **No look-alikes.** A literal without a datatype is an `xsd:string`, whatever it looks like: `"true"`, `"42"`, `"1.5"`, `"2026-04-15"`, `"13:45:00"`, `"2026-04-15T13:45:00Z"` and `"urn:a"` are strings. A client that means another datatype names it.
- **Lexical forms.** A literal of a datatype other than `xsd:string` and `xsd:anyURI` takes the lexical forms of XSD only, after XSD's whitespace (tab, line feed, carriage return and space) is removed at its ends, which gives the verdict of XSD's whitespace collapse; any other whitespace, such as a no-break space, answers `400`. An `xsd:string` keeps its whitespace, and an `xsd:anyURI` is trimmed of any whitespace at its ends, as an IRI is. In the term form a bare `true`, `false` or whole number is such a lexical form too. An `xsd:boolean` is `true`, `false`, `1` or `0`, case-sensitive, and is stored and returned as `true` or `false`, so `TRUE` and `True` answer `400` in every form. A number takes the XSD form of its datatype: an integer type takes an optional sign and decimal digits, `xsd:decimal` adds a fraction (`1.`, `.5`), and `xsd:double` and `xsd:float` add an exponent (`1e3`). A form that JavaScript's `Number()` reads as a number but XSD does not, such as `0x1F`, `0b11` or `0o7`, answers `400`.
- **JSON numbers.** A JSON number in the legacy form is valid where its value fits the datatype and JavaScript holds it exactly. For an integer type that is an integer at most 2^53 − 1 (`9007199254740991`) in magnitude, and `decimal` refuses a larger magnitude too, which JavaScript holds rounded; send such a value as a string. For `decimal`, a JSON number that JavaScript writes with an exponent, such as `0.0000001` (`1e-7`), answers `400` before the write starts; send such a decimal as a string too.

An `xsd:decimal` or `xsd:integer` is stored in PostgreSQL's `numeric`, which holds at most 131,072 digits before the decimal point and 16,383 after it. A larger value answers `400` with a message that names the limit, written and in a dry run alike. The limits count the value as stored, without leading zeros or the trailing zeros of a fraction.

### IRIs, and where a literal may stand

Two rules of [ADR 0009](../architecture/adr-0009-subjects-and-predicates-are-iris.md):

- **The subject and the predicate of a triple are IRIs; only the object can be a literal.** `POST /triples`, `POST /triples/batch` and `POST /triples/transaction`, dry runs included, answer `400` with `subject must be an IRI; only the object of a triple can be a literal` (or `predicate …`) for a subject `{ "type": "string", "value": "abc" }` or a predicate `{ "term": "5" }`. In a best-effort batch only that item fails. Reads and searches are not restricted.
- **An IRI follows the IRI grammar.** It holds no whitespace or other control character (U+0000 to U+0020, U+007F to U+009F), none of `<>"{}|^`, the backtick or the backslash, none of the bidirectional formatting characters (U+061C, U+200E, U+200F, U+202A to U+202E and U+2066 to U+2069) and no line or paragraph separator (U+2028, U+2029), since 2026-12-21 ([#238](https://github.com/SynArch-NL/HealthyData/issues/238)), and a `%` only where it starts a percent-encoding (`%7E`). An IRI as subject, predicate or object, and a datatype IRI, is absolute: it starts with a scheme such as `https:` or `urn:`. HD does not parse the host or the path further, so `http://a.1` is an IRI. The value of an `xsd:anyURI` literal follows the same grammar and may be relative or empty, as XSD allows: `"../a"^^xsd:anyURI`, `"#x"^^xsd:anyURI` and `""^^xsd:anyURI` are stored. Anything else answers `400`.

The grammar keeps the characters out that change the order in which an IRI is displayed, or break its line, but not every way to show it in another order: right-to-left letters reorder the parts of an IRI around them, and a percent-encoded bidirectional formatting character (`%E2%80%AE`) is a valid IRI. A client that displays an IRI shows it as in a left-to-right embedding of its own (in HTML, `<bdi dir="ltr">`), as RFC 3987 §4.1 requires, and leaves a bidirectional formatting character percent-encoded when it decodes an IRI for display, as its §3.2 does.

Triples and IRIs that an older HD stored, or that SQL outside the API wrote, stay readable and can be deleted. [`docs/operations/terms-outside-the-iri-rules.md`](../operations/terms-outside-the-iri-rules.md) lists them. A stored IRI outside the grammar cannot be a search value, which answers `400` (one that is outside it only by whitespace at its ends is trimmed, and the search looks for the trimmed IRI): it is found by its `valueListId`, and a search keeps the rules of input (decided on 2026-12-19, [#239](https://github.com/SynArch-NL/HealthyData/issues/239)). Its `rdfTerm` percent-encodes, as UTF-8, each character that the grammar refuses, and a `%` that starts no percent-encoding as `%25`: the stored `http://a/> <http://b/` has the `rdfTerm` `<http://a/%3E%20%3Chttp://b/>`, one IRI in Turtle and in SPARQL. That is another IRI than the stored one, which `rawValue` keeps: a stored `http://a/>` and a stored `http://a/%3E` have the same `rdfTerm`. A `\u` escape would not do, because SPARQL 1.1 undoes it before it parses a query.

### Datatypes and their tables

OneDB stores each RDF term kind in a table of its own ([ADR 0002](../architecture/adr-0002-one-table-per-rdf-term-kind.md)): IRIs in `dtIri`, `xsd:string` literals in `dtString`, literals of a datatype without a table of its own (`xsd:anyURI`) in `dtTypedLiteral` with their datatype, language-tagged literals (`"Bloeddruk"@nl`, `rdf:langString`) in `dtLangString` with their tag, and each other datatype in its own `dt*` table. A read takes the RDF term from the table that holds the value; nothing is inferred from the value itself, and HD stores no annotation triples. The namespace `urn:healthydata:onedb:meta:`, where HD recorded term kinds before the split, stays reserved: writes into it answer `400`.

Each literal datatype has one row in the registry of `src/domain/datatypes/literal-datatypes.ts`, and its table in `src/infrastructure/onedb-values/one-db-value.tables.ts`; the lists of the API, its Swagger enums and the storage derive from them. `npm run check:documents` compares this table with both.

| API/RDF input | `dataTypeId` | Table |
| --- | ---: | --- |
| `short` / `xsd:short` | `1` | `dtShort` |
| `int` / `xsd:int` | `2` | `dtInt` |
| `long` / `xsd:long` | `3` | `dtLong` |
| `decimal`, `numeric`, `xsd:decimal` | `4` | `dtDecimal` |
| `integer` / `xsd:integer` | `5` | `dtInteger` |
| `float` / `xsd:float` | `6` | `dtFloat` |
| `double` / `xsd:double` | `7` | `dtDouble` |
| `date` / `xsd:date` | `8` | `dtDate` |
| `time` / `xsd:time` | `9` | `dtTime` |
| `dateTime` / `xsd:dateTime` | `10` | `dtDateTime` |
| `string` / `xsd:string` | `11` | `dtString` |
| `boolean` / `xsd:boolean` | `12` | `dtBoolean` |
| `hexBinary` / `xsd:hexBinary` | `13` | `dtBinary` |
| `uri`, `<...>`, `termType: "iri"` | `14` | `dtIri` |
| `xsd:anyURI` (and any later datatype without a table of its own) | `15` | `dtTypedLiteral`, with the datatype IRI in `literalDatatypes` |
| `rdf:langString` (`"tekst"@nl`) | `16` | `dtLangString`, with the tag in `languageTags` |

Key choices:

- `integer` is stored in `dtInteger`, not in the smallest integer table it fits; `short`, `int` and `long` have tables of their own beside it.
- `decimal` and legacy `numeric` both land in `dtDecimal`.
- An IRI is never confused with a string that looks like one, and `"x"`, `<x>` and `"x"^^xsd:anyURI` on one subject and predicate are three triples.

Supported RDF literal datatypes:

- `xsd:string`
- `xsd:boolean`
- `xsd:short`
- `xsd:int`
- `xsd:long`
- `xsd:integer`
- `xsd:decimal`
- `xsd:double`
- `xsd:float`
- `xsd:date`
- `xsd:time`
- `xsd:anyURI`
- `xsd:dateTime`
- `xsd:hexBinary`
- `rdf:langString`, only with a language tag, and only as object

Applications that want to record namespace, prefix or other RDF conventions explicitly can store those triples themselves through the same generic endpoints.

### Dates and times

- `xsd:dateTime` takes the lexical form `YYYY-MM-DDThh:mm:ss`, with an optional fraction and a time zone, `Z` or `+hh:mm`/`-hh:mm` up to 14 hours. The year runs from `0001` to `9999`, also after the conversion to UTC, and the date must exist in the calendar; `24:00:00` is the start of the next day. Anything else answers `400`: also a time without seconds, a date without a time, a lowercase `t` or `z`, an extended year such as `+002026`, and forms that JavaScript's `Date` would accept, such as `April 15, 2026 13:45:00 Z`.
- HD stores the instant in UTC to the millisecond and drops further fraction digits, since SHACL's comparisons of `xsd:dateTime` (`sh:minInclusive`, `sh:lessThan` …) see milliseconds only; what a shape judged is what is stored. It returns `YYYY-MM-DDThh:mm:ss.fffZ`: `"2026-04-15T15:45:00+02:00"` is returned as `"2026-04-15T13:45:00.000Z"`, `"…13:45:00.123456Z"` as `"…13:45:00.123Z"`.
- `xsd:date` takes `YYYY-MM-DD` from `0001-01-01` to `9999-12-31`, and is stored and returned unchanged. The time zone of HD's process does not affect either datatype.
- A stored value outside those years, from an older HD (a UTC year after 9999) or from SQL outside the API (a year BC), is read as the `xsd:dateTime` or `xsd:date` it is, with years BC as XSD 1.1 counts them (`44 BC` is `-0043`), so it can be read and deleted; it cannot be written again. A stored fraction finer than milliseconds, which only SQL outside the API can write, is read to the millisecond.
- `xsd:time` takes `hh:mm:ss` with up to six fraction digits, without a time zone. It is stored and returned in its canonical form, without trailing zeros in the fraction: `"13:45:00.10"` and `"13:45:00.1"` are one value, returned as `"13:45:00.1"`, and `"13:45:00.000"` is `"13:45:00"`. The time zone of HD's process does not affect it either.

### Floating-point values

- `xsd:float` and `xsd:double` take finite values only: `INF`, `-INF` and `NaN` answer `400`. An `xsd:float` is stored as a 32-bit value, so a value beyond its range, such as `"1e39"^^xsd:float`, would round to infinity and answers `400` as well, written and in a dry run alike. The largest float, `"3.4028235e38"`, is stored.
- A value that an earlier version stored as infinity reads back in the canonical XSD form, `INF` or `-INF`, as `rawValue` and in `rdfTerm`, so `sh:datatype xsd:float` accepts it, and range constraints such as `sh:minInclusive` compare it as an infinity. It can be read and deleted, not written again.

### Large values and characters outside the BMP

- The size of an `xsd:hexBinary`, `xsd:string` or `xsd:anyURI` value is bounded by `HTTP_BODY_LIMIT_BYTES` and the validation limits, not by `sh:datatype`: SHACL checks the lexical form of these datatypes in linear time (`rdf-validation` 0.1.3, pinned in `package.json`). An image of 8 MiB, sent as 16,777,216 hex digits, needs a body limit above the default 8 MiB.
- `sh:datatype xsd:string` and `sh:datatype xsd:anyURI` accept the characters above U+FFFF, such as emoji, and refuse U+FFFE and U+FFFF with `DatatypeMismatch`. A lone surrogate does not reach them: the API refuses it (see "DTO validation").

### Language-tagged literals

An object can be a language-tagged literal (`rdf:langString`), as a term such as `{ "term": "\"Bloeddruk\"@nl" }` or in the structured form:

```json
{
  "subject": { "term": "<https://example.org/concept/blood-pressure>" },
  "predicate": { "term": "<http://www.w3.org/2000/01/rdf-schema#label>" },
  "object": { "termType": "literal", "value": "Blood pressure", "language": "en" }
}
```

Its object reads back as `{ "dataType": "dtLangString", "rawValue": "Blood pressure", "language": "en", "rdfTermType": "literal", "rdfDatatype": "rdf:langString", "rdfTerm": "\"Blood pressure\"@en", ... }`.

- The tag must be a well-formed BCP 47 language tag (RFC 5646); otherwise the write answers `400`. RDF compares tags case-insensitively, so HD stores, matches and returns them in lower case: `"x"@NL-be` is `"x"@nl-be`.
- `datatype` may be left out or be `rdf:langString`; any other datatype together with a language answers `400`, and so does `rdf:langString` without a language. A `null` in any of the term fields answers `400` as well.
- Only an object can be language-tagged, as only an object can be a literal (see "IRIs, and where a literal may stand").
- The literal is stored in its own table, `dtLangString`, with its tag in the lookup table `languageTags` (ADR 0002). `"x"@nl`, `"x"@en` and `"x"` (`xsd:string`, in `dtString`) are three different values and, on one subject and predicate, three triples; a pattern in `POST /triples/subjects/search` matches on value and language, and a transaction that deletes one leaves the others.
- SHACL validation sees the literal with its language, so `sh:languageIn`, `sh:uniqueLang`, `sh:datatype rdf:langString` and `sh:pattern` apply to it; see [Storing shapes](#storing-shapes) for where `sh:languageIn` and `sh:pattern` deviate from SHACL Core.
- `POST /triples`, `POST /triples/batch`, `POST /triples/transaction` and `POST /triples/subjects/search` accept them; so does `sh:in` of the legacy `POST /validation/subjects/:subjectValueListId`, and the resolved shape summaries return the language of such a member.

### Query input

`GET /triples` supports three filter styles:

- exact `Triple.id`
- exact `valueList.id` for subject, predicate or object
- semantic filters such as `subjectType + subjectValue`

Key rules:

- `subjectType` and `subjectValue` must be supplied together
- the same applies to `predicateType + predicateValue` and `objectType + objectValue`
- `cursor` and `offset` are mutually exclusive
- `limit` and `offset` are decimal digits, leading zeros allowed; any other form, such as `0x10`, `1e3`, `+5`, `" 5 "` (with spaces), `1.5` or an empty value, answers `400`
- `limit` is between `1` and `1000`; without `limit` a page contains `50` triples
- `offset` is between `0` and `TRIPLE_QUERY_MAX_OFFSET` (default `100000`, configurable up to `9007199254740991`, JavaScript's largest safe integer); a larger integer answers `400`. PostgreSQL reads every row an offset skips, so a deeper page follows `nextCursor`, which costs the same at any depth
- `GET /triples/subjects/:subjectValueListId` and its predicate route return at most `TRIPLE_SUBJECT_PAGE_SIZE` triples (default `10000`) in ascending `Triple.id`, with `limit` set to that size. When more follow, the response has `nextCursor`, and `?cursor=<nextCursor>` reads the next page; the last page has no `nextCursor`. A client that may meet a subject with more triples than one page follows `nextCursor`. The pages are no snapshot: a write between two of them can give the client the first page of the old graph and the rest of the new one
- `POST /triples/subjects/search` paginates the same way with `cursor` and `limit` (between `1` and `1000`, default `50`); there `limit` is a JSON integer or a string of decimal digits, as in the query of `GET /triples`, so `"0x10"`, `"+5"` and `true` answer `400`, and it counts subjects, each with all of its triples. A search takes at most `TRIPLE_SEARCH_MAX_PATTERNS` patterns (default `20`, configurable up to `50`) and at most `TRIPLE_SEARCH_MAX_OBJECTS` objects over all its patterns (default `10000`); every pattern and object counts as sent, repeated ones too, and more answers `400` before any value is looked up. HD looks the values of all patterns up together and searches patterns that resolve to the same values once
- `includeMetadata` has one default, `true`, on every route that reads triples (table below); `false` leaves the RDF term fields `rdfTermType`, `rdfDatatype` and `rdfTerm` out of the values
- the semantic filters name a table through the legacy `type`: `objectType=string&objectValue=x` finds the `xsd:string` literal `"x"` in `dtString`, not `"x"@nl` in `dtLangString`; `POST /triples/subjects/search` takes language-tagged terms
- the value of a semantic filter parses as the legacy form of a body parses its value (see "Triple input"): `objectType=boolean&objectValue=1` finds the stored `true`, and `objectValue=TRUE` or `objectType=double&objectValue=0x1F` answers `400`

`includeMetadata` per route (one default and one parser since 2026-12-20, [#130](https://github.com/SynArch-NL/HealthyData/issues/130)):

| Route | Where | Default |
| --- | --- | --- |
| `GET /triples` | query: `true` or `false`, in any case and with spaces around it; another value answers `400` | `true` |
| `GET /triples/subjects/:subjectValueListId` and its predicate route | query, as `GET /triples` | `true` |
| `POST /triples/subjects/search` | body: a JSON boolean; `null` gives the default | `true` (it was `false` until 2026-12-20) |

`GET /triples/:tripleId` and the triples that a write returns always carry the RDF term fields.

## Response Conventions

The triple responses use an expanded form. Besides IDs, the subject, predicate and object are returned as expanded values with:

- `valueListId`
- `dataTypeId`
- `dataType`: the typed value table, which holds one RDF term kind: IRIs are `dtIri` (`14`), `xsd:string` literals `dtString` (`11`), `xsd:anyURI` literals `dtTypedLiteral` (`15`), language-tagged literals `dtLangString` (`16`)
- `rawValue`: the lexical form
- `language` for a language-tagged literal: its lower-case tag. It is part of the stored value, so it is present with `includeMetadata=false` too; clients that never write a language-tagged literal never see it
- `datatype` for a value of `dtTypedLiteral`: the absolute IRI of its datatype (`http://www.w3.org/2001/XMLSchema#anyURI` for an `xsd:anyURI` literal). Like `language`, it is part of the stored value, so it is present with `includeMetadata=false` too; only such a value has it. HD returned it before 2026-12-20 too; since then `TripleValueResponseDto` declares it
- optionally `rdfTermType`
- optionally `rdfDatatype`: the prefixed name of a datatype that the API takes (`rdf:langString` for a language-tagged literal). A `dtTypedLiteral` value of another datatype, which only SQL outside the API stores, gets the absolute IRI of its datatype, as the validator judges it, and `rdfTerm` writes that IRI as an IRI term (`"5"^^<https://example.org/units#kg>`). The exception is a datatype IRI spelled like one of those prefixed names, such as the absolute IRI `xsd:boolean` with the scheme `xsd`: a prefixed name always means its own datatype, so such a value reads as an `xsd:string`, with its text quoted in `rdfTerm`
- optionally `rdfTerm`, for example `"Bloeddruk"@nl`

A value carries only these fields. An e2e test in `tests/triples-api.e2e-spec.ts` writes a value to every typed value table (a value of each literal datatype, an IRI and a language-tagged literal), reads them with `includeMetadata` and without, and fails on a field that `TripleValueResponseDto` in the OpenAPI document does not declare.

For example, a triple with a boolean object, in its expanded form:

```ts
{
  tripleId: '44',
  subjectValueListId: '101',
  predicateValueListId: '102',
  objectValueListId: '103',
  subject: {
    valueListId: '101',
    dataTypeId: 14,
    dataType: 'dtIri',
    rawValue: 'https://example.org/fhir/Patient/42',
    rdfTermType: 'iri',
    rdfTerm: '<https://example.org/fhir/Patient/42>'
  },
  predicate: {
    valueListId: '102',
    dataTypeId: 14,
    dataType: 'dtIri',
    rawValue: 'https://example.org/openEHR/value',
    rdfTermType: 'iri',
    rdfTerm: '<https://example.org/openEHR/value>'
  },
  object: {
    valueListId: '103',
    dataTypeId: 12,
    dataType: 'dtBoolean',
    rawValue: true,
    rdfTermType: 'literal',
    rdfDatatype: 'xsd:boolean',
    rdfTerm: 'true'
  }
}
```

This form matters for higher-level projects, because:

- the IDs can be used for follow-up calls
- `rawValue` can be used for business logic
- the RDF metadata can be used for semantic processing
- `includeMetadata=false` remains available for lighter read flows

## Write Behavior Of `POST /triples`

Functionally, the write flow is:

1. The API input is validated and mapped.
2. The service opens a transaction and takes the validation lock, which serializes all validated writes. A write waits for it at most `DB_LOCK_TIMEOUT_MS`, in a queue in the process without a database connection, and otherwise answers `503` `LockTimeout` ([Limits on waiting](#limits-on-waiting)).
3. It stores subject, predicate and object through the correct `dt*` table and `valueList`, reusing existing values.
4. Then the actual `Triples` record is written. The table that holds each value records its RDF term kind and datatype (ADR 0002), so nothing else is written.
5. The result is validated with SHACL Core against the stored shapes: the complete dataset, or with `SHACL_INCREMENTAL_VALIDATION=true` only what the write can affect. A violation returns `400` and rolls back the transaction.
6. After the commit, the newly written triple is read back and returned in expanded form.

This way clients immediately get back the final storage result, including generated IDs and semantic metadata.

## Batch Behavior Of `POST /triples/batch`

The API layer supports two explicit modes:

- `all-or-nothing`
- `best-effort`

Meaning:

- `all-or-nothing`: the whole batch is written in one transaction and validated once before the commit; an error in input, storage or validation rolls back the whole batch
- `best-effort`: each item is written and validated in its own transaction, like a single `POST /triples`, and errors are reported per item

For other projects this is an important integration point. Those who need strict consistency choose `all-or-nothing`; those who accept partial success in import flows choose `best-effort`.

An `all-or-nothing` batch with an item that passes the request's schema check and then fails before anything is written (an invalid value or term, a literal subject or predicate, a triple in HD's reserved namespace) answers `400` with the message of the first such item and its 0-based position in `items` as `index`, as the `index` of an item of a `best-effort` batch (since 2026-12-20, [#130](https://github.com/SynArch-NL/HealthyData/issues/130)). A request that the `ValidationPipe` refuses, such as an item with an unknown field or a `type` that is not a datatype name, has no `index`: its message names the item by its path (`items.<n>.…`). A SHACL violation is a verdict on the batch as a whole, of the dataset as written, and has no `index`; its results name the focus nodes. An unexpected error of HD while it maps an item answers `500` (`Unexpected batch mapping error`) with that item's `index` as well.

A batch takes at most `TRIPLE_BATCH_MAX_ITEMS` items (default `250000`, the default of `SHACL_MAX_DATA_TRIPLES`), and a best-effort batch at most `TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS` (default `100`): it validates each item in a transaction of its own under the validation lock, so a large one holds every other write back for as long as it runs. `POST /triples/transaction` takes at most `TRIPLE_TRANSACTION_MAX_INSERTS` inserts and `TRIPLE_TRANSACTION_MAX_DELETES` deletions (default `250000` each). A request above one of these answers `400` with the maximum, before its items are validated and before anything is read or written. The request body limit (`HTTP_BODY_LIMIT_BYTES`) and the validation limits apply as well. Storage passes values, valueList rows and triples as one array parameter per column, so PostgreSQL's limit of 65,535 parameters per statement is not a batch limit.

By default, batch writes return the expanded triple for each successful input. A client that only needs the transaction count can send `includeItems: false`. Successful triple projections are then neither built nor returned; `total`, `succeeded` and `failed` always remain available. In `best-effort`, error items remain available, so partial failures stay traceable. The field is optional and defaults to `true`, which keeps existing clients compatible.

In `best-effort`, `succeeded` counts the items that committed and `failed` the others, as `items` lists them. A best-effort item reads its triple back after its commit; when that read fails, for example with `503` `DatabaseUnavailable`, the item has committed all the same and is a success without `triple`: `{"index":0,"success":true}` (since 2026-12-21, [#272](https://github.com/SynArch-NL/HealthyData/issues/272)), and HD logs a warning that names the item and the status of the read. Its triple was stored, and a read of its subject returns it unless another write has deleted it since.

A `best-effort` batch whose client closes the connection stops before its next item (since 2026-12-21, [#252](https://github.com/SynArch-NL/HealthyData/issues/252)): the item that runs goes on to its commit or its rollback, as every item is all or nothing, and the items after it are neither validated nor written, so they no longer hold other writes back. The client, which is gone, gets no answer: a client that gives up on a batch, on a timeout of its own for example, finds the items that succeeded before the stop stored, and none after it; sending the batch again stores each triple once, as HD stores a triple once. HD sees the connection of its peer: a proxy in between stops the batch only when it closes its own connection to HD as its client goes. The batch's audit line names the items it left (`notProcessed`, see "Audit" in [Authentication, scopes and TLS](#authentication-scopes-and-tls)).

## Exact Replacement With `POST /triples/transaction`

`POST /triples/transaction` deletes exact triples by ID and inserts new ones in one transaction: `{deleteTripleIds, insert, expectedStateHash, dryRun}`. It is meant for managing data and shapes, and requires the `triples:transaction` scope; inserting or deleting a shape triple also requires `shapes:write`, for the dry run as well. Only client credentials grant them: the `x-triple-mutation-token` header was removed (see below).

1. Send the change with `dryRun: true`. The response contains `expectedStateHash` (a SHA-256 of the exact graphs of all affected subjects), the counts and the validation report of the intended end state. The report judges the inserted values as storage will hold and read them back (a decimal `"1.50"` as `1.5`, a time `"13:45:00.10"` as `13:45:00.1`, a float as PostgreSQL writes its 32-bit value, `"133.203125"` as `133.20312`), so it gives the commit's verdict, and a value that the parse of its datatype refuses answers `400` here as it would at the commit. Nothing is written.
2. Send the same change with `dryRun: false` and that hash. If an ID to delete is missing or duplicated, or the affected graphs have changed since the dry run, the route answers `409`. A violation answers `400` and rolls back the whole transaction.

The response (`TripleTransactionResponseDto`) is the same for a dry run and a commit, and a commit has two fields more (since 2026-12-20, [#130](https://github.com/SynArch-NL/HealthyData/issues/130)). The touched subjects are the subjects of the deleted triples and of the inserts.

| Field | Dry run | Commit |
| --- | --- | --- |
| `dryRun` | `true` | `false` |
| `expectedStateHash` | The SHA-256 of the touched subject graphs as they are: the hash to send with the commit. | The hash that the request sent, which was checked. |
| `deletedCount`, `insertedCount` | The triples to delete, and the inserts as the request lists them. | The same, as committed. |
| `validation` | The report of the intended end state. | The report of the dataset as written. |
| `insertedTripleIds` | absent | The id of the triple of each insert, as a string, in the order of `insert`. An insert of a triple that was stored already, or that the request lists twice, gets the id of the stored triple. |
| `stateHash` | absent | The SHA-256 of the touched subject graphs after the commit, read in the same transaction and computed as a dry run computes `expectedStateHash`: a dry run of a next change to the same subjects returns it, as long as no other write changes their graphs in between. |

Only the designated triples are deleted; shared values and other graphs stay. A value also stays after its last triple is deleted, and a later write of it uses it again; the database owner erases it ([`docs/operations/erasing-values.md`](../operations/erasing-values.md), ADR 0008).

## Validation API

Writes are validated with SHACL Core (`shacl-engine`) against shapes that are stored as triples in the same store; [Storing shapes](#storing-shapes) describes the supported constructs and how to store shapes.

The production write path runs `shacl-engine@1.1.3` directly on RDF from
OneDB. A single snapshot contains the data and the stored shapes, including RDF lists,
nested shapes, logical combinations, Core targets, the property paths the engine evaluates (see [Storing shapes](#storing-shapes)) and
`rdfs:subClassOf` semantics. There is no schema registry, extra table or default
domain content. Install a complete shape set in one atomic batch.

Single writes and both batch modes validate the complete resulting graph,
including indirectly affected resources. With `SHACL_INCREMENTAL_VALIDATION=true` a
write validates only the focus nodes whose verdict the write can change, together with
everything their validation reads; a write that touches the shapes still validates in full, and so does one whose part of the data takes longer to read than a full validation
(see [Incremental SHACL validation](../architecture/incremental-validation.md)). It is off by default. All-or-nothing commits everything or nothing;
best-effort judges each individual write as its own transaction.
A PostgreSQL transaction lock serializes these writes, with a limit on the wait
(see [Limits on waiting](#limits-on-waiting)). Direct SQL writes
outside the API must take the same lock, `pg_advisory_xact_lock(184702, 1)` ([standing decisions](../architecture/standing-decisions.md#one-validation-lock-for-every-validated-write)); they are not covered by API validation.

The validation routes are:

- `GET /validation/capabilities`: the engine, the profile, the unsupported features, whether incremental validation is on, the limits (`mutationTimeoutMs`, `auditTimeoutMs`, `maxDataTriples`, `maxReportResults`, `workerMaxOldGenerationMb`), and `storedShapes`, whether the stored shapes let a write validate incrementally, as this instance last read them (below). With incremental validation on, the route reads the fingerprint of the stored shapes, as every incremental write does. That read looks up the terms of the shapes by their IRIs and their triples through the indexes of `Triples`, so its cost grows with the triples of the shapes, lists and subclasses, not with the store ([Incremental SHACL validation](../architecture/incremental-validation.md#when-to-validate-in-full-after-all)). The route still needs the database, so it is not a liveness probe: `/health` is.
- `POST /validation/dataset`: validates the complete stored dataset without changing anything. Use it after SQL writes outside the API, or to check a dataset that predates a shape change. It holds the validation lock for its whole validation, up to `SHACL_AUDIT_TIMEOUT_MS`, so writes wait for it and answer `503` `LockTimeout` after `DB_LOCK_TIMEOUT_MS`.

`storedShapes` of `GET /validation/capabilities` (added 2026-12-20, [#145](https://github.com/SynArch-NL/HealthyData/issues/145); fields may be added to it, as to the whole response):

| Field | Meaning |
| --- | --- |
| `validation` | `incremental`: a write that does not touch the shapes validates only what it can affect, unless that takes longer to read than a full validation or leads to a literal that cannot be looked up ([Incremental SHACL validation](../architecture/incremental-validation.md#when-to-validate-in-full-after-all)). `full`: every write validates in full, because incremental validation is off, the shapes read without bound, or the analysis of what they read exceeds its bound ([Incremental SHACL validation](../architecture/incremental-validation.md#read-patterns-srcvalidationshaclcore-read-patternsts)). `unknown`: this instance has not read the stored shapes since it started or since they last changed, as another instance can change them; it stays so until the next full validation of a write that commits, or a dry run or an audit, reads them. |
| `reason` | Present unless `validation` is `incremental`: why not, such as `incremental validation is off`, `a path of unbounded length`, `a recursive shape`, `the read analysis exceeds its bound of 160000 units of work`, `the shapes are not known yet` or `the stored shapes have changed since they were read`. A text for people; its wording may change. |

Each HD instance answers for itself: an instance keeps the shapes that its last full validation found, with a fingerprint of the stored shapes ([Incremental SHACL validation](../architecture/incremental-validation.md#when-to-validate-in-full-after-all)).

### Storing shapes

Shapes are ordinary triples in the same store as the data, written through the same routes. Because they follow the OneDB storage contract, a few rules apply:

- Write a complete shape set in one `all-or-nothing` batch or one `POST /triples/transaction`, so validation never sees half a shape set. A write that touches the shapes validates the whole dataset against the new shapes.
- OneDB has no blank nodes. Give node shapes, property shapes, RDF list nodes and path nodes an IRI of their own. The validator treats as blank nodes exactly the nodes of the shapes' lists and paths: the nodes of the lists that `sh:in`, `sh:and`, `sh:or`, `sh:xone`, `sh:languageIn` and `sh:ignoredProperties` name, and the path nodes that `sh:path` reaches (`rdf:first`/`rdf:rest` sequences, `sh:inversePath`, `sh:alternativePath`, `sh:zeroOrMorePath`, `sh:oneOrMorePath`, `sh:zeroOrOnePath`). As SHACL has it for a blank node, `sh:pattern`, `sh:minLength` and `sh:maxLength` hold for none of them. Any other IRI stays an IRI, also an RDF list in data. Reports and refusals name every node by its IRI, in their messages too. Such a node of the shapes may not be used as a predicate (`InvalidShapesGraph`), and a literal may not stand in for one. A write that makes a node part of the shapes' lists or paths is refused with `InvalidShapesGraph`, naming the node, when that node carries stored `rdf:first`, `rdf:rest` or path-operator triples that the write does not send itself: such triples may have been written, without `shapes:write`, before any shape named the node. Send a shape with the nodes of its lists and paths in one write, in an all-or-nothing batch or a transaction: in a best-effort batch each item is a write of its own. A stored triple that a write sends again was there before it, so sending only the triple that names a stored list again is no takeover. Sending planted triples with the shape makes them part of it, so do that only for triples that belong to it. Otherwise delete them and write the shape in one transaction: a deletion in a write of its own leaves a gap in which they can be written again. A takeover stored before this check is not found by the audit ([ADR 0005](../architecture/adr-0005-blank-nodes-of-the-shapes-only.md), [#163](https://github.com/SynArch-NL/HealthyData/issues/163)).
- `sh:in`, `sh:and`, `sh:or`, `sh:xone`, `sh:languageIn`, `sh:ignoredProperties` and sequence and alternative paths take an RDF list: an `rdf:first`/`rdf:rest` chain that ends in the IRI `rdf:nil`. A list that ends in a literal, also one spelled like `rdf:nil`, and a value of `sh:in` that is not a list are rejected with `InvalidShapesGraph`.
- A property path is one step, or a sequence of two or more steps. A step is a predicate; `sh:inversePath`, `sh:zeroOrOnePath`, `sh:zeroOrMorePath` or `sh:oneOrMorePath` around a predicate; or `sh:alternativePath` of predicates. For example `(ex:id [sh:inversePath ex:id])` and `([sh:alternativePath (ex:p ex:q)] ex:r)` are supported. The engine reads the operand of an operator as a predicate, so a path that nests operators finds no or too few values, and a constraint on it would not be checked. HD refuses such a path with `InvalidShapesGraph`: an operator around another operator (`[sh:inversePath [sh:alternativePath (ex:p ex:q)]]`), an alternative with a member that is not a predicate, an operator around a sequence, a sequence inside a sequence (write it as one sequence instead), and `rdf:nil` (`()`) as the whole path, which the engine reads as an empty sequence ([ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md), [#116](https://github.com/SynArch-NL/HealthyData/issues/116)). HD evaluates `sh:zeroOrMorePath` and `sh:oneOrMorePath` itself: it evaluates a repetition path from a focus node in time linear in the nodes and edges it reaches from there, and evaluates it again for each focus node of the shape ([#194](https://github.com/SynArch-NL/HealthyData/issues/194)); `SHACL_MAX_PATH_EDGES` bounds the sum ([Limits of a validation](#limits-of-a-validation)).
- Counts and lengths (`sh:minCount`, `sh:maxCount`, `sh:minLength`, `sh:maxLength`, `sh:qualifiedMinCount`, `sh:qualifiedMaxCount`) are `xsd:integer` literals, `sh:pattern` and `sh:flags` are `xsd:string`, and `sh:closed`, `sh:deactivated`, `sh:uniqueLang` and `sh:qualifiedValueShapesDisjoint` are `xsd:boolean`. `sh:class`, `sh:datatype`, `sh:nodeKind`, `sh:targetClass`, `sh:targetSubjectsOf` and `sh:targetObjectsOf` take an IRI.
- A shape has at most one value of `sh:in` and `sh:languageIn`, as SHACL Core has it, and of the parameters that take a single value, such as `sh:datatype`, `sh:minCount` and `sh:pattern`. A second value is refused with `InvalidShapesGraph`, which names the parameter ([#78](https://github.com/SynArch-NL/HealthyData/issues/78)). Several values of `sh:class`, `sh:node`, `sh:not`, `sh:property`, `sh:and`, `sh:or`, `sh:xone`, `sh:hasValue`, `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals` are each a constraint of their own, as in SHACL Core. HD evaluates each value of the last five itself, with the engine's check of one value: the engine reads one value of each, so it failed on two values of `sh:hasValue` and compared the others with the values of every predicate of the focus node ([ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md)). HD also validates each list of `sh:and`, `sh:or` and `sh:xone` itself, with the engine's check of one list: the engine joined the members of all lists of one parameter into one list, so that two lists of `sh:or` accepted a node that conforms to a member of either ([#301](https://github.com/SynArch-NL/HealthyData/issues/301)).
- `rdfs:subClassOf` triples in the store count for `sh:targetClass` and `sh:class`, as SHACL Core defines.
- Literal values in shapes (`sh:in`, `sh:hasValue`, the range constraints) must match how OneDB stores values; OneDB normalizes some lexical forms, for example `xsd:dateTime` to UTC.
- The members of `sh:languageIn` are `xsd:string` literals in lower case (`"nl"`, `"en-us"`): HD stores language tags in lower case, so an upper-case member is refused with `InvalidShapesGraph`. So is the wildcard `"*"`, which the engine would match against no tag at all; to allow any language, leave `sh:languageIn` out. `sh:message`, `sh:name` and `sh:description` may be language-tagged; a validation report joins all messages of a result with `; `, whatever their language.
- `sh:pattern` runs as a JavaScript regular expression, not in the XPath dialect that SHACL names. Character class subtraction and the classes `\i` and `\c` do not exist, and `\p{Lu}` is not a Unicode class, because the `u` flag is not accepted. `sh:flags` takes only `i`, `m` and `s`. A pattern that can take exponential time on some values is refused with `InvalidShapesGraph`: one in which a part that repeats (`*`, `+`, `{2,}`, `{25}`) holds a quantifier whose count varies (`*`, `+`, `?`, `{1,3}`), as `^(a+)+$` and `^(a?){25}a{25}$` do; one with more than 25 varying quantifiers; and one with syntax the check cannot read, such as lookbehind. An optional part and a fixed count are fine: `^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$` and `^[1-9][0-9]{3}( ?[A-Z]{2})?$` are accepted. The check is a heuristic. It also refuses `^[a-z]+(-[a-z]+)*$`, which runs in linear time; `^[a-z](-[a-z]|[a-z])*$` matches the same values and is accepted. It lets `^(a|a)*$` and polynomial patterns such as `.*.*=.*` through, which the mutation timeout then bounds ([ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md)).

SPARQL, scripts, AF, imports and recursive shapes are rejected, and so is
`sh:qualifiedValueShapesDisjoint true`, which needs a design of its own
([ADR 0004](../architecture/adr-0004-refuse-disjoint-qualified-value-shapes.md),
[#102](https://github.com/SynArch-NL/HealthyData/issues/102)). So are a property path that nests path operators, `sh:flags` other than `i`, `m` and `s`,
a `sh:pattern` that can backtrack exponentially, and a `sh:languageIn` member with an upper-case letter or the
wildcard `*`, where the engine's verdict would be wrong or costly
([ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md); see the rules above
and the deviations that are documented instead below). A dataset that already holds such a shape answers
400 to every validated write until a write with `shapes:write` removes or corrects the refused triple: it sets
`sh:qualifiedValueShapesDisjoint` to `false`, or changes the path, the pattern or the flags. A `sh:languageIn` member is replaced
in the same transaction, or the `sh:languageIn` triple is deleted; deleting only the member's `rdf:first` leaves a
malformed list.
`InvalidShapesGraph` (400) distinguishes schema errors from data violations.

The engine deviates from SHACL Core in a few places that HD does not refuse. A shape that relies on SHACL Core there gets another verdict:

- **Closed shapes.** A closed shape (`sh:closed true`) allows the first predicate of every property shape's path, where SHACL Core allows only the paths that are IRIs. A forward `ex:p` is therefore allowed by `[sh:inversePath ex:p]`, a sequence `(ex:p ex:q)`, `[sh:zeroOrMorePath ex:p]`, `[sh:oneOrMorePath ex:p]` and `[sh:zeroOrOnePath ex:p]`, and by `[sh:alternativePath (ex:p ex:q)]`, which does not allow `ex:q`. The path of a deactivated property shape is not allowed.
- **Implicit class targets.** Every `sh:NodeShape` is an implicit class target, also when it is not an `rdfs:Class`, so data typed with the IRI of a node shape is validated against it. A `sh:PropertyShape` that is also an `rdfs:Class` is not one, so data typed with its IRI is not validated against it.
- **`sh:languageIn` prefixes.** It matches a prefix without a hyphen boundary: `("en")` also accepts `@eng`, not only `@en` and `@en-us`.

A run of the W3C SHACL Core test suite is recorded in [ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md#conformance-run).

For example, an observation must have exactly one status, `final` or `amended`. In Turtle, with every node an IRI:

```turtle
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://example.org/> .

ex:ObservationShape a sh:NodeShape ;
  sh:targetClass ex:Observation ;
  sh:property ex:ObservationShape-status .

ex:ObservationShape-status sh:path ex:status ;
  sh:minCount 1 ;
  sh:maxCount 1 ;
  sh:in ex:ObservationShape-status-in-1 .

ex:ObservationShape-status-in-1 rdf:first "final" ; rdf:rest ex:ObservationShape-status-in-2 .
ex:ObservationShape-status-in-2 rdf:first "amended" ; rdf:rest rdf:nil .
```

Each statement becomes one item of the batch, with full IRIs in the `term` input form, for example `{ "subject": { "term": "<https://example.org/ObservationShape-status>" }, "predicate": { "term": "<http://www.w3.org/ns/shacl#minCount>" }, "object": { "term": "1" } }`.

### Validation reports

One contract (`ShapeValidationResponseDto`) serves every route that returns a report: the `validation` of a transaction's dry run and commit, `POST /validation/dataset` and the subject routes. The `400` of a write that violates a shape, and the `error` of such an item in a best-effort batch, carry `errors`, `appliedShapeIds` and `truncated` beside `message`; a best-effort item's `503` carries `code` and `retryable` as a whole request's does.

| Field | Meaning |
| --- | --- |
| `valid` | No result has severity Violation. Only a Violation blocks a write. |
| `conforms` | There is no result of any severity. On `POST /validation/subjects/:id/resolved`, `valid`, `conforms`, `errors` and `warnings` are those of the subject. |
| `errors`, `warnings` | The results with severity Violation, and those with Warning or Info. |
| `appliedShapeIds` | The shapes that had a target. |
| `truncated` | Present and `true` when the report was cut: at `SHACL_MAX_REPORT_RESULTS` results (default 1,000) or at 4,000,000 characters of results as JSON, nested `details` included. Violations come before warnings, and results in the order of their focus node, shape, path and value, so full and incremental validation keep the same ones. Texts that are the same for their first 300 characters have a fixed order too, but not that of the alphabet. For a value, these characters start with its term kind (`Literal`, `NamedNode`). `valid` and `conforms` count every result. |

A result has `code`, `shapeId` and `sourceShape` (the shape), `subject` and `focusNode` (the focus node, by its IRI), `constraintComponent`, `severity`, `message`, `details` (the results of nested shapes, such as `sh:node`), and where they apply:

- `path`: the IRI of a predicate path; any other path in SPARQL property path syntax with full IRIs: `^<p>` for `sh:inversePath`, `<p>*`, `<p>+` and `<p>?` for the repeated paths, `(<p>|<q>)` for `sh:alternativePath`, steps of a sequence joined by `/`. Each IRI in it, the bare IRI of a predicate path too, is percent-encoded as the `rdfTerm` of an IRI is (see [IRIs, and where a literal may stand](#iris-and-where-a-literal-may-stand)), so that an IRI that an older HD stored with a character the IRI grammar refuses cannot end its term or the path: the stored predicate `http://a/> <http://b/` gives the path `http://a/%3E%20%3Chttp://b/`, and as an inverse path `^<http://a/%3E%20%3Chttp://b/>`. The path of IRIs that follow the grammar is unchanged (since 2026-12-20, [#237](https://github.com/SynArch-NL/HealthyData/issues/237)).
- `actualCount` (`MinCountViolation`, `MaxCountViolation`): the number of distinct value terms, so `"x"@nl` and `"x"@en` are two.
- `expectedClass`, `expectedDatatype` and `actualDatatype`, `expectedNodeKind` and `actualNodeKind`.

A result does not return the value that failed. A report reaches the client and often its logs, which must not hold the data; the focus node and the path find it. This is a choice, recorded in the decision index.

The `code` of a result names its SHACL constraint component: `MinCountViolation`, `MaxCountViolation`, `ClassMismatch`, `DatatypeMismatch`, `NodeKindMismatch` and `InViolation`, and `<Name>Violation` for any other component (`sh:PatternConstraintComponent` gives `PatternViolation`). `TargetClassMismatch`, of `POST /validation/subjects/:id` only, means that the subject lacks the JSON shape's `targetClass`; it has no `constraintComponent` and no `path`.

The errors of the validation layer:

| Status | `code` | `retryable` | Meaning |
| --- | --- | --- | --- |
| `400` | `InvalidShapesGraph` | | The shapes are malformed or use a refused construct. |
| `503` | `ValidationTimeout` | `false` | The engine ran longer than `SHACL_MUTATION_TIMEOUT_MS` (`SHACL_AUDIT_TIMEOUT_MS` for the audit and the subject routes). |
| `503` | `ValidationResourceLimit` | `false` | The dataset is above `SHACL_MAX_DATA_TRIPLES`, or the worker ran out of its heap (`SHACL_WORKER_MAX_OLD_GENERATION_MB`). |
| `503` | `ValidationWorkLimit` | `false` | The steps of the validation's paths and targets followed more edges than `SHACL_MAX_PATH_EDGES` (default 2,000,000), it visited more shapes than `SHACL_MAX_SHAPE_VISITS` (default 1,000,000), or it held more results than `SHACL_MAX_HELD_RESULTS` (default 400,000), summed over its shapes and focus nodes ([Limits of a validation](#limits-of-a-validation)). The message is `SHACL path edge limit exceeded`, `SHACL shape visit limit exceeded` or `SHACL result limit exceeded`. |
| `503` | `ValidationEngineFailure` | `false`; `true` when the worker was stopped from outside by a signal | The engine failed, or its worker ended during the validation (one that ends between two validations is replaced, with a warning in HD's log). The message is fixed (`SHACL validation engine failure`); the engine's own goes to HD's log. |

None of the four `503` codes is retryable: the same request against the same data and shapes takes the same time, memory and work, and a request's time starts when the worker takes it, not while it waits for the worker. The exception is a worker stopped from outside by a signal, as at shutdown or by the system's out-of-memory killer, which another worker or instance can replace; a worker that crashes would crash again. The waits of the database layer (`DatabaseUnavailable`, `LockTimeout`) are retryable; see "Error handling".

### Limits of a validation

Worker errors, timeouts and the limits return recognizable 503 codes and a rollback, never a bypass. The worker caches compiled shapes by content hash, never data.

The worker is a child process of HD ([ADR 0012](../architecture/adr-0012-validation-in-a-child-process.md)),
which gets none of HD's settings: a validation that runs out of its heap ends that process, not HD,
and the next validation starts a new one. HD logs each end of that process and each timeout as a
warning, and each restart with why the previous process ended; with incremental validation on, it
logs why a write validates in full ([Incremental SHACL validation](../architecture/incremental-validation.md)).

Defaults: 30 seconds of engine execution per mutation, 5 minutes for an audit,
250,000 stored triples and a worker heap limit of 1,024 MiB.
All four are configurable through the SHACL environment variables; the heap through
`SHACL_WORKER_MAX_OLD_GENERATION_MB`. A full validation holds the whole dataset in the
worker's memory, measured on synthetic data: about 18 MiB plus 1.9 KiB per triple for resources
of twelve classes, and about 28 MiB plus 2.26 KiB for triples of one predicate that each have a
subject of their own. 1,024 MiB held about 520,000 triples of the first data and 2,048 MiB about
1,050,000, so a higher `SHACL_MAX_DATA_TRIPLES` needs a larger heap. HD warns at start when
`SHACL_MAX_DATA_TRIPLES` is above (heap − 64) × 362, which keeps a margin of 25% on 2.26 KiB per
triple; the defaults are within it. In the default mode the limit bounds the whole store: above
it every validated write answers `503` `ValidationResourceLimit`. Memory is needed beyond the
worker's heap as well: at 250,000 triples and the default heap, the worker's process peaked at
about 750 MiB and HD's own at about 360 MiB.
`GET /validation/capabilities` reports all four under `limits`
(`workerMaxOldGenerationMb` for the heap), and the report limit as `maxReportResults`.

A validation is also bounded in its work: `SHACL_MAX_PATH_EDGES` (default 2,000,000) is the most
edges that the steps of one validation follow, summed over its shapes and focus nodes, in both
validation modes, in a dry run, in an audit and in the legacy subject routes. Each step counts the
edges it follows from every node where it starts, a repetition path every edge of its walk. Most
steps are those of the property paths; the steps by which the engine finds the targets of
`sh:targetSubjectsOf` and `sh:targetObjectsOf` and the subclasses of a class count too, and so do
those of compiling the shapes, which the worker does in the first validation with them and again
after a validation that ended with an error. So a full validation can follow more edges than an
incremental one, and the same request a few more on a worker that compiles its shapes. Above the
bound the worker ends the validation with `503` `ValidationWorkLimit` ("SHACL path edge limit
exceeded"), and HD logs a warning that names the setting. The sum can grow with the square of the data, although each focus node takes time linear
in what its path reaches: for focus nodes on one chain that their repetition path follows, such as
`sh:targetClass` over a hierarchy with `[sh:oneOrMorePath ex:partOf]`, or for a sequence path
through one node with many edges. A chain of 4,000 such nodes follows about 8,000,000 edges and
took about a minute; with the default the validation ends after about 16 seconds, before the
mutation timeout. The store of resources of twelve classes above, under 96 property shapes, follows
about 0.9 edges per triple: 225,000 at 250,000 triples and 945,000 at 1,050,000. The default allows
about eight edges per triple at the default triple limit, so a larger `SHACL_MAX_DATA_TRIPLES` can
need a larger bound. `GET /validation/capabilities` does not report it. With
`SHACL_INCREMENTAL_VALIDATION=true` an instance learns the shapes only from a full validation that
passes: until then, after a start or a change of the shapes, every write to a store whose full
validation is over the bound is refused, as it is for a store whose full validation runs past the
mutation timeout.

`SHACL_MAX_SHAPE_VISITS` (default 1,000,000) bounds the visits of shapes in one validation in the
same places: each validation of a shape at a focus node, at a target or at a value node that
`sh:node`, `sh:property`, `sh:qualifiedValueShape`, `sh:and`, `sh:or`, `sh:xone` or `sh:not`
leads to, summed over its shapes and focus nodes. HD validates a shape wherever a validation reaches
it, with the outcome SHACL Core gives ([#102](https://github.com/SynArch-NL/HealthyData/issues/102)):
the engine validated a shape once at a focus node and replayed its results where it reached the
shape there again, without the results of its nested property shapes. There is one exception: when
the validation has found that a shape conforms at a node with an IRI, without a warning either, it
does not validate the shape there again
([#312](https://github.com/SynArch-NL/HealthyData/issues/312)). That changes no report, and a visit
that is left out does not count. So nested shapes over a node that many focus nodes share cost
little while the data conforms: with two levels of `sh:node`, 2,000 focus nodes that share a node
with 250 values take about 4,500 visits, in about 0.6 seconds. The visits still grow with the routes
from the targets to a shape in three cases:

- **The shape fails there.** It is validated again for each route, with the shapes below it that
  fail: when f of the 250 values fail, about 2,000·(4 + 2·f) visits. When nearly everything below a
  shared node fails, the validation ends at this bound or at `SHACL_MAX_HELD_RESULTS`, and so does a
  write to that node, which validates every focus node that shares it.
- **The visits run side by side.** The engine validates the members of `sh:and`, `sh:or` and
  `sh:xone`, and the values of a `sh:qualifiedValueShape` at one focus node, at the same time. Those
  that reach a shape that they share before one of them has found that it conforms each validate it.
- **The node is a literal.** HD remembers only nodes with an IRI, so a shape that conforms at a
  literal is validated there again for each route.

In these cases the visits double with each level of shapes that reaches the next level twice, as two
shapes that fail and each nest the next level's pair, or `sh:and` of one shape twice, and they
multiply with the root shapes that share their focus nodes. Above the bound the worker ends the
validation with `503` `ValidationWorkLimit` ("SHACL shape visit limit exceeded"), and HD logs a
warning that names the setting. Stores of 250,000 triples under three sets of shapes in use took
1.15 to 1.53 visits per triple, and an incremental validation of a write of about 30 triples there
about 60, both measured while HD left out no visit. The default allows four per triple at the default
triple limit, so a larger `SHACL_MAX_DATA_TRIPLES` can need a larger bound, and so can nested shapes
that fail over shared nodes, which can take hundreds of visits per triple; shapes whose visits
double, and keep no results, end at the default within about 13 seconds. The bound counts visits,
not concurrent validations: `sh:and` of one shape twice at each level, whose branches the engine
validates at the same time, can still exhaust the worker's heap first, which ends with `503`
`ValidationResourceLimit`. Shapes whose every visit keeps a result, such as a warning at each level
of nested property shapes, end at `SHACL_MAX_HELD_RESULTS` (below). `GET /validation/capabilities` does
not report it. With incremental validation an instance learns the shapes from a full validation
that passes, as above.

`SHACL_MAX_HELD_RESULTS` (default 400,000) bounds the results that one validation holds, in the
same places: each result of a constraint and each result nested in the details of another, such as
those of the shape of `sh:node` or of the members of `sh:or`, summed over its shapes and focus
nodes. It is not the size of the report, which `SHACL_MAX_REPORT_RESULTS` sets. The engine builds
the results of every member of `sh:and`, `sh:or`, `sh:xone` and `sh:not` and of every value of a
qualified shape, and drops them when the constraint holds, as when another member of `sh:or`
conforms: those are given back, so a store that conforms holds none. The worker holds the others
until the report is made, 0.7 to 1.5 KiB each, the most for a result with a value, so validations
of a million such results ran out of the default heap
([#302](https://github.com/SynArch-NL/HealthyData/issues/302)). Above the bound the worker ends the
validation with `503` `ValidationWorkLimit` ("SHACL result limit exceeded"), and HD logs a warning
that names the setting; a validation under it gives the report it gave before. A store of 250,000
triples in which every resource violated five constraints held 218,351 results, and the default
allows 1.8 times that. At the default, 400,000 results of 1.5 KiB take about 590 MiB: a validation
of a million such results over 50,100 triples ends at it after about 6 seconds, where without it
the worker ran out of its heap after about 12. The bound does not reserve the heap that the data
takes. Beside about 250,000 triples of resources with four literal values each, the default heap
held 450,000 such results and not 500,000; beside 250,000 triples of one predicate that each have a
subject of their own, the heaviest data above, it held 300,000 and not 350,000. So a store near the
triple limit in which every triple gives results can still exhaust the heap before the bound, and
answer `503` `ValidationResourceLimit` as it did without the bound; a lower bound or a larger
`SHACL_WORKER_MAX_OLD_GENERATION_MB` ends it at the bound. A larger `SHACL_MAX_DATA_TRIPLES` can need a lower bound, and a larger
bound a larger `SHACL_WORKER_MAX_OLD_GENERATION_MB`. `GET /validation/capabilities` does not report
it. With incremental validation an instance learns the shapes from a full validation that passes,
as above.

### Legacy JSON shape adapters

Three older routes remain for existing clients. The routes under `/validation/subjects/:subjectValueListId` are legacy adapters to the same engine. Their JSON shape format can only express `sh:targetClass`, `sh:path`, `sh:class`, `sh:nodeKind`, `sh:datatype`, `sh:in`, `sh:minCount` and `sh:maxCount`, and the shape summaries they return are not the validation source.

- `POST /validation/subjects/:subjectValueListId` validates an existing subject against a JSON shape in the request. The shape is converted to RDF with the subject as `sh:targetNode`; a subject without the shape's `targetClass` as `rdf:type` returns a `TargetClassMismatch` error in the report. The target class and `sh:class` look at the stated `rdf:type` only: unlike for a stored shape, an instance of a subclass (`rdfs:subClassOf`) does not count. A `path` is the predicate it names: a `path` that carries stored `rdf:first` or path-operator triples, which make it a node of a list or path of the shapes to the validator, is refused with `InvalidShapesGraph`, naming the path ([#206](https://github.com/SynArch-NL/HealthyData/issues/206)).
- `POST /validation/subjects/:subjectValueListId/resolved` validates the whole dataset against the stored shapes and returns the results for this subject.
- `GET /validation/subjects/:subjectValueListId/shapes` returns summaries of the stored shapes whose `sh:targetClass` matches an `rdf:type` of the subject, in the JSON shape format. Constructs the format cannot express are left out, so the summaries are not the validation source. With `includeGraph=true` the response also contains the subject graph and the complete stored shape graph (`shapeTriples`), read without a validation run; the client then needs `triples:read` as well, since the subject graph is data.

The `path` of a JSON shape is taken as sent, without the check of the IRI grammar, and a result gives it with what the grammar refuses percent-encoded, as any IRI of a path (see [Validation reports](#validation-reports)): the path `https://example.org/a b` comes back as `https://example.org/a%20b`, a path that follows the grammar as sent (since 2026-12-20, [#237](https://github.com/SynArch-NL/HealthyData/issues/237)). A member of their `sh:in` takes the input forms of a triple component, with the same kinds: an unknown `type` or `termType` answers `400`. It is parsed as the object of a triple is, so it has the canonical form of the value a write stores, and a form that a write refuses answers `400` (since [#140](https://github.com/SynArch-NL/HealthyData/issues/140)): `"1.50"^^xsd:decimal` matches a stored `1.5` and the time `13:45:00.100` a stored `13:45:00.1`, and `TRUE` as a boolean, `0x1F` as a double and the decimal JSON number `1e-7` answer `400`. A `minCount` or `maxCount` is a JSON integer of at least `0` or a string of decimal digits, as the `limit` of the subject search: `"0x10"`, `"1e3"`, `""` and `true` answer `400`. Unlike for that `limit`, so does `null`; leave a count out to set none. A JSON shape has at most `VALIDATION_SHAPE_MAX_PROPERTIES` properties (default `1000`) and at most `VALIDATION_SHAPE_MAX_IN_VALUES` `in` values over all of them (default `10000`; the setting takes at most `12000`, which the default worker heap holds with a margin of a quarter beside a store of the subject alone, as measured under [Limits of a request](#limits-of-a-request)); more answers `400` with the maximum. Its IRIs, the `id` and `targetClass` and the `path` and `class` of each property, have at most 2,048 characters each, counted as UTF-16 code units; a longer one answers `400` with the maximum. The worker gets the shape beside the stored data, which is all that `SHACL_MAX_DATA_TRIPLES` counts. The two `POST` routes read the whole store and hold the validation lock for their validation, as `POST /validation/dataset` does, so a write waits for them at most `DB_LOCK_TIMEOUT_MS`, and they wait for a write within the same limit (`503` `LockTimeout`, `retryable: true`). An unknown subject answers `404` before the lock is waited for. A `minCount` greater than the `maxCount` of the same property answers `400`.

## Limits of a request

The HTTP request body limit is configurable through `HTTP_BODY_LIMIT_BYTES` (default `8388608`, i.e. 8 MiB; at most 64 MiB). It applies to all routes, including the transactional `POST /triples/batch`; a body above the configured limit returns `413` before any processing or storage starts. A JSON body may nest at most 32 levels of objects and arrays; a deeper one returns `400` before it is validated.

A JSON body holds at most as many values, and of them objects and arrays, as the largest request that its route takes by HD's settings, and each of its objects at most 32 members (HD's widest has seven). A body with more returns `400` with the limit before it is validated, so that the validation of a body costs work in proportion to what its route takes (since [#251](https://github.com/SynArch-NL/HealthyData/issues/251)). A value is an object, an array, a string, a number, a boolean or a null, each counted once, the body itself included. Each of the two numbers is 100, for the fields beside the arrays, plus:

- `POST /triples`: 12 values, the most that a triple has (a language-tagged literal with its datatype as its object), of which 4 objects;
- `POST /triples/batch`: the same per triple at `TRIPLE_BATCH_MAX_ITEMS`, but no more than one value per 11 bytes and one object per 19 bytes of `HTTP_BODY_LIMIT_BYTES` (the densest triple has 78 bytes for 7 values, of which 4 objects); or, where that is more, 22 values, of which 4 objects, per item at `TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS`, without that bound (an item of a best-effort batch that fails alone can have all six fields in each component, or none, in fewer bytes);
- `POST /triples/transaction`: the same per triple at `TRIPLE_TRANSACTION_MAX_INSERTS`, within the same bytes, plus one value per deletion at `TRIPLE_TRANSACTION_MAX_DELETES`;
- `POST /triples/subjects/search`: 7 values, of which 3 objects and arrays, per pattern at `TRIPLE_SEARCH_MAX_PATTERNS`, and 5 values, of which 1 object, per object at `TRIPLE_SEARCH_MAX_OBJECTS`;
- `POST /validation/subjects/:subjectValueListId`: 8 values, of which 2 objects and arrays, per property at `VALIDATION_SHAPE_MAX_PROPERTIES`, and 7 values, of which 1 object, per `in` value at `VALIDATION_SHAPE_MAX_IN_VALUES` (an `in` value takes `null` for `type`, `term`, `termType` and `datatype`, so it can have all six fields);
- a route that reads no body: the largest of these.

With the defaults, one triple takes 112 values, of which 104 objects and arrays, a batch 762,700 and 441,605, a transaction 1,012,700 and 441,605, a subject search 50,240 and 10,160, and a JSON shape 78,100 and 12,100; with a body limit of 64 MiB, a batch takes 3,000,100 and 1,000,100, and a transaction 3,250,100 and 1,000,100. The numbers follow the settings. For the triples of a batch or a transaction they follow the smaller of two: what its maximum of triples holds and what the body limit holds. With the defaults the body limit is the smaller, so a higher `TRIPLE_BATCH_MAX_ITEMS` alone changes nothing.

Before a body is validated, HD also checks that the body is no array (`Request body must be an object`), and that a field that its DTO declares as an object, and each element of a field that it declares as an array of objects, is no array: one that is returns `400` with its path, in the form of the validation's messages (`subject must be an object`, `items.0 must be an object`), since [#251](https://github.com/SynArch-NL/HealthyData/issues/251). A value of another type there is left to the validation, which refuses it too.

The arrays of a request and the `offset` of `GET /triples` have maxima of their own, each a setting; a request above one returns `400` with the maximum before anything is read or written ([Batch Behavior Of `POST /triples/batch`](#batch-behavior-of-post-triplesbatch)). The arrays of a body are counted before the `ValidationPipe` validates their items, and before the check of its objects: past parsing the body and checking its depth and its values, the refusal does no work for each item, and an invalid item does not change it (since 2026-12-21, [#251](https://github.com/SynArch-NL/HealthyData/issues/251)). A body with more JSON values, or objects and arrays, than its route takes gets that refusal first. The page size of the subject reads refuses nothing: it splits a read into pages.

| Setting | Bounds | Default |
| --- | --- | --- |
| `TRIPLE_BATCH_MAX_ITEMS` | the `items` of `POST /triples/batch` | `250000` |
| `TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS` | the `items` of a best-effort batch, which validates each item on its own under the validation lock | `100` |
| `TRIPLE_TRANSACTION_MAX_INSERTS` | the `insert` of `POST /triples/transaction` | `250000` |
| `TRIPLE_TRANSACTION_MAX_DELETES` | the `deleteTripleIds` of `POST /triples/transaction` | `250000` |
| `TRIPLE_SEARCH_MAX_PATTERNS` | the `patterns` of `POST /triples/subjects/search` ([Query input](#query-input)) | `20` |
| `TRIPLE_SEARCH_MAX_OBJECTS` | the `objects` of all those patterns together | `10000` |
| `TRIPLE_QUERY_MAX_OFFSET` | the `offset` of `GET /triples`; a deeper page follows `nextCursor` | `100000` |
| `TRIPLE_SUBJECT_PAGE_SIZE` | the triples in one response of `GET /triples/subjects/:subjectValueListId` and its predicate route | `10000` |
| `VALIDATION_SHAPE_MAX_PROPERTIES` | the `properties` of the JSON shape of `POST /validation/subjects/:subjectValueListId` | `1000` |
| `VALIDATION_SHAPE_MAX_IN_VALUES` | the `in` values of all those properties together | `10000` |

The defaults of the batch and the transaction are those of `SHACL_MAX_DATA_TRIPLES`: a client may write or replace a whole dataset in one request.

`VALIDATION_SHAPE_MAX_IN_VALUES` takes at most `12000`, which the default worker heap holds with a margin of a quarter beside a store of the subject alone; stored triples come on top, within `SHACL_MAX_DATA_TRIPLES`. The values cost the most over 1,000 properties, each with `path`, `class`, `nodeKind`, `minCount` and `maxCount`, with the shape's IRIs at 2,048 characters: 19,000 validated on the default heap, 19,500 did not, and 12,000 validated on 768 MiB ([#259](https://github.com/SynArch-NL/HealthyData/issues/259)). `npx tsx scripts/measure-shape-in-values.ts` repeats the measurement on the heap that `SHACL_WORKER_MAX_OLD_GENERATION_MB` sets, and with `--search` finds the most values that validate in each layout.

## Limits on waiting

A request waits for a pooled connection, for the validation lock, for PostgreSQL and for the
client's own data, and each of these waits has a limit while PostgreSQL answers. The four `DB_*` and
`HTTP_*` limits below are environment variables in milliseconds, from 1 to 86,400,000 (a day):

| Variable | Default | Bounds | When exceeded |
| --- | --- | --- | --- |
| `DB_POOL_ACQUIRE_TIMEOUT_MS` | `10000` | the wait for a pooled connection, connecting included | `503` `DatabaseUnavailable`, `retryable: true`; also when PostgreSQL cannot be reached or refuses the connection |
| `DB_LOCK_TIMEOUT_MS` | `60000` | the wait of a write, a dry run, an audit or a legacy subject validation for the validation lock, in the process and in PostgreSQL together; a connection that the pool gives only after that limit adds up to `DB_POOL_ACQUIRE_TIMEOUT_MS` | `503` `LockTimeout`, `retryable: true`; nothing is written |
| `DB_STATEMENT_TIMEOUT_MS` | `60000` | one SQL statement (PostgreSQL's `statement_timeout`; not the work of `COMMIT`, which PostgreSQL does not cancel) | PostgreSQL cancels the statement, also when its caller has gone; `503` `StatementTimeout`, `retryable: false` |
| `HTTP_REQUEST_TIMEOUT_MS` | `60000` | the time a client takes to send a whole request, headers and body (also Node's `headersTimeout`, which is no longer) | Node answers `408` and closes the connection; it checks every 30 seconds, so the answer can come up to 30 seconds later |
| `SHACL_MUTATION_TIMEOUT_MS`, `SHACL_AUDIT_TIMEOUT_MS` | `30000`, `300000` | the validation of a write and of an audit | `503` `ValidationTimeout` (see [Limits of a validation](#limits-of-a-validation)) |

The validation lock serializes the writes, dry runs and audits (the legacy subject validations
included) of every HD instance on one database. Within one process they wait for it in a queue, first come first served, without a
database connection; only the first of them waits in PostgreSQL. So writers that wait cannot take
the pool from reads. `GET /health` checks the database over a connection of its own, so it answers
while the pool is busy. PostgreSQL sees up to `DB_POOL_MAX` + 1 connections per instance (the pool
closes one that is idle for `DB_IDLE_TIMEOUT_MS`, by default 10 seconds), plus those
of the previous pool while a renewed client certificate replaces it. The limit on the validation lock
applies to that lock only: the rest of the write's transaction has the database's own
`lock_timeout`, and another lock that is not free in time answers `503` `LockTimeout` "Timed out
waiting for a database lock".

An audit (`POST /validation/dataset`, and the legacy `POST /validation/subjects/:subjectValueListId`
and `.../resolved`) holds the validation lock for its whole validation, up to
`SHACL_AUDIT_TIMEOUT_MS`: writes that arrive meanwhile wait, and answer `503` `LockTimeout` after
`DB_LOCK_TIMEOUT_MS`. An audit therefore validates a state that no write changes while it runs.
Reading a snapshot instead would not let writes through sooner: the validator runs one validation at
a time, so they would wait behind the audit there, without a limit. Since every validation in a
process holds the validation lock, none waits in the validator's queue behind another
([#165](https://github.com/SynArch-NL/HealthyData/issues/165)).

HD's connections to PostgreSQL use TCP keepalive, first probing after 10 seconds without traffic, so
an idle connection that goes silent without being closed is given up after the operating system's
keepalive probes fail, not after its default idle time of hours.

A statement whose reply does not come within `DB_STATEMENT_TIMEOUT_MS` plus five seconds ends its
connection. PostgreSQL cancels a statement that runs longer than `DB_STATEMENT_TIMEOUT_MS` itself and
answers, so this limit is for a reply that never comes: a server or proxy that keeps the connection
open without answering acknowledges HD's data and its keepalive probes, so TCP never gives up on it,
and a host that has gone while HD's data is unacknowledged, TCP gives up on only after minutes. The
limit applies to every statement of a transaction (`BEGIN`, the attribution, `COMMIT` and `ROLLBACK`
included), to a read, and to the database check of `GET /health`. The request answers `503`
`Database connection lost` (`GET /health`: `Database is unavailable`), and the pool drops the
connection. Whether a `COMMIT` that got no reply took effect is unknown, and HD logs that.

The writes behind it in the process go on once PostgreSQL sees that HD ended the connection: the
backend's transaction ends, and with it the validation lock. Writes that waited for the lock longer
than `DB_LOCK_TIMEOUT_MS` meanwhile (60 seconds by default, less than the 65 seconds of the reply
limit) have answered `503` `LockTimeout` before that. When PostgreSQL does not see the connection end,
because the network between them dropped its state without a word, the backend keeps the validation
lock, for the writes of every instance, until the limit on a session idle in a transaction below ends
it. When the backend is blocked sending a large reply, it does not act on that limit or on
`statement_timeout`, and keeps the lock until its own TCP gives up on the connection.

PostgreSQL ends a session of HD that stays idle in a transaction for longer than
`SHACL_AUDIT_TIMEOUT_MS` plus `SHACL_MUTATION_TIMEOUT_MS` plus five seconds
(`idle_in_transaction_session_timeout`, set when the connection starts; 335 seconds by default, and at
most 2,147,483,647 milliseconds, the largest value PostgreSQL takes). A transaction of HD is idle
while the SHACL worker validates. This ends a transaction that an HD process left behind when it
went, or that HD can no longer reach, which releases the validation lock it held.

## Cross-cutting Behavior

### Authentication, scopes and TLS

HD authenticates services and enforces coarse scopes; the application on top of it authenticates its end users and decides what they may do ([ADR 0001](../architecture/adr-0001-authentication-and-authorization.md)). HD is never exposed to browsers, and an application must not proxy HD routes to its clients unchanged.

**Transport.** HD terminates TLS itself (`TLS_MODE=required`, the default; TLS 1.2 or higher, `TLS_MIN_VERSION`) with a certificate of its environment's CA. Callers trust that CA's `root_ca.crt` (`NODE_EXTRA_CA_CERTS` or an explicit `ca` option) and verify the certificate; health checks too. HD reloads a renewed certificate without a restart: open connections keep their session, new ones get the new certificate.

**Credential.** Every route except `GET /health`, `GET /docs` and `GET /docs/openapi.json` requires

```http
Authorization: Bearer <clientId>.<secret>
```

HD splits the token on the first `.`. A client id matches `^[a-z0-9][a-z0-9-]{0,63}$`. A generated secret is 32 random bytes as base64url without padding (43 characters, `scripts/hash-client-secret.ts`); HD holds only its hash, the lowercase hex SHA-256 of the secret's UTF-8 bytes, in `AUTH_CLIENTS`:

```json
[{ "id": "ehr-api", "scopes": ["triples:read", "triples:write", "validation:read"], "secretHashes": ["<sha256 hex>", "<sha256 hex of the next secret>"], "certificateSubject": "ehr-api" }]
```

An entry has `secretHashes` (one to four, for rotation without downtime), `certificateSubject` (the CN of its client certificate, see below), or both; ids and certificate subjects are unique. HD refuses to start without a client unless `AUTH_DISABLED=true`, and refuses `AUTH_DISABLED=true`, `TLS_MODE=off` and the public secret of its own development client (`hd-dev`) unless `NODE_ENV` is `development` or `test` (without `NODE_ENV` HD runs as production, [ADR 0011](../architecture/adr-0011-fail-closed-without-node-env.md)); the log line reads `Invalid environment configuration: …`. Outside production that secret only gives a warning at startup. A non-empty `TRIPLE_MUTATION_TOKEN` is refused in every environment (see below). The client ids `anonymous`, `triple-mutation-token` and `system` are HD's own and refused in `AUTH_CLIENTS`; `triple-mutation-token` names the removed token in older audit lines.

**Client certificates.** With `TLS_CLIENT_CERT=optional` or `required` (and `TLS_MODE=required`), HD asks every connection for a client certificate and has OpenSSL verify it against `TLS_CLIENT_CA_FILE`, the environment's root: the chain, the validity period, and a key usage that allows client authentication. The handshake does not fail over the certificate; HD judges the verdict per request, so `/health` and `/docs` stay reachable without one:

- A verified certificate that is still valid authenticates the client whose `certificateSubject` is its CN (`credential: certificate` in the audit line). Only the CN counts, not the SANs. A CN that names no client, or a subject with more than one CN, answers `401`; HD does not fall back to a bearer credential, so a stray certificate cannot be combined with a guessed secret.
- A bearer credential next to the certificate must name the same client, or the request answers `401`; its secret is not checked, so a caller can keep sending it while it switches.
- Under `optional`, a request without a certificate, or with one that did not verify (another CA, expired, not for client authentication), continues with the bearer credential as above.
- Under `required`, such a request answers `401` whatever bearer credential it carries. A client without `certificateSubject` cannot authenticate; the startup log names such clients, and the `secretHashes` that are no longer used. `AUTH_DISABLED=true` cannot be combined with `required`.
- A keep-alive connection can outlive the certificate it was opened with. HD checks the validity period per request; a request on such a connection is treated as without a verified certificate, and its answer carries `Connection: close`, so the client's next connection presents its renewed certificate.

The refusal reasons in the log are `unknown-certificate`, `conflicting-credentials`, `certificate-required` (none presented, under `required`), `certificate-not-verified` and `certificate-expired`, with the certificate's CN, SHA-256 fingerprint and OpenSSL's error where there is one; the `401` itself is the same as for every other refusal. Under `optional` a certificate that did not authenticate the request does not stay silent either, because the caller's secret would otherwise hide a certificate (or its renewal) that no longer works: when the bearer credential (or, under `AUTH_DISABLED=true`, the anonymous client with `credential: none`) authenticates instead, HD writes a warning `{"event":"certificate-ignored","reason":"certificate-not-verified","client":"ehr-api","credential":"bearer","certificate":{"subject":…,"fingerprint":…,"error":…},…}` (reason `certificate-expired` for a connection that outlived its certificate), once per connection, also for reads and for requests that Fastify answers before the route (`400`, `404`, `413`), and serves the request as usual; when nothing authenticates it, the refusal line carries the certificate as `ignoredCertificate`. HD watches `TLS_CLIENT_CA_FILE` with the server certificate and applies a replaced root to new handshakes. The transition per environment is `off`, then `optional` while the callers get certificates one by one (the audit line shows which ones present them), then `required`, after which the `secretHashes` are removed. Switch to `required` only once every caller has run through a renewal of its certificate and past the expiry of the certificate it had before: until that certificate expires (about 8 hours after a renewal with 24-hour certificates), a caller that failed to pick up the renewal still authenticates with the old one, so `credential: certificate` and the absence of `certificate-ignored` prove nothing before then. After it, a caller still on the old certificate shows `certificate-ignored` (`certificate-not-verified` with an expiry error on new connections, `certificate-expired` on an open one). The wait counts per process, from a renewal that happened while the process ran: a process started after the client's last renewal (a deploy, a scale-out, a restart after a crash) loaded the new certificate at once, and only the next renewal and the expiry after it test whether it picks renewals up. The certificate in the audit line (since 2026-10-28) shows per request which certificate authenticated; it narrows the check but does not replace it. The line names no process, agent or source address, so which lines belong to one process must come from the caller's side (a single replica with a single HTTP agent, the caller's own logs, its deploy times). When it does, a process that wrote with its previous certificate and, without a restart in between, with the renewed one has picked up that renewal; reads count only with `AUDIT_LOG_READS=true`. A single write with the renewed certificate proves less: a caller that loads its certificate only at its first call and keeps it shows the renewed certificate too and fails at the next expiry. Its absence proves nothing either, since a keep-alive connection or a resumed TLS session keeps showing the certificate it began with.

**Scopes.** The table of [Modules And Routing](#modules-and-routing) gives the scope of each route. `shapes:write` is needed in addition for any write (insert or delete, on the three write routes, a dry run included) that touches SHACL shape triples, and `GET /validation/subjects/:id/shapes` with `includeGraph=true` needs `triples:read` as well, since the answer holds the subject's triples. Give each caller its own client with the fewest scopes it needs.

A triple touches the shapes when its subject, predicate or IRI object is a term of the SHACL namespace (`http://www.w3.org/ns/shacl#`), or when its subject is part of the stored shapes: a subject with a stored SHACL predicate or SHACL IRI object (a shape, a path node), or a node of an RDF list that hangs, directly or through enclosing lists, from a triple with a SHACL predicate, such as the list of `sh:in`, a sequence `sh:path`, the list under `sh:inversePath` or a sequence nested in a sequence. Classes and properties that a shape names, and RDF lists in data, do not count; a stored object counts by its RDF term kind, so a string literal that spells a SHACL IRI does not make its subject a shape. Nor does `rdfs:subClassOf`: a class hierarchy widens what `sh:class` accepts and `sh:targetClass` targets, but it is application data, and a client that may write `rdf:type` can change what a shape targets anyway; keep it with the installation client if it must be protected. For deletions the stored triple decides. The check runs in the write's transaction under the validation lock, before anything is written, so a refused write writes nothing; a best-effort batch is refused as a whole.

**Answers.** A missing `Authorization` header, a malformed one, an unknown client id, a wrong secret and a refused client certificate all answer the same, before HD reads the request body (so broken JSON without credentials is a `401` as well, and so is a request to a route that does not exist):

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer

{"statusCode":401,"message":"Authentication required","method":"GET","path":"/triples","timestamp":"2026-10-20T12:00:00.000Z"}
```

A valid credential without the scope of the route, a write that touches the shapes without `shapes:write`, or `GET /validation/subjects/:id/shapes` with `includeGraph=true` without `triples:read`:

```http
HTTP/1.1 403 Forbidden

{"statusCode":403,"message":"triples:write scope required","method":"POST","path":"/triples","timestamp":"2026-10-20T12:00:00.000Z"}
```

The `message` is always `<scope> scope required`, naming the missing scope (`shapes:write scope required` for shapes). `method`, `path` and `timestamp` are those of the request, as in every error.

**End user.** An optional `x-on-behalf-of` header carries an opaque identifier of the end user the client acts for, at most 256 printable characters in UTF-8 (no control or format characters and no line or paragraph separators). Send it as UTF-8: HD decodes the header bytes as UTF-8, and bytes that are no valid UTF-8 answer `400`. HD writes it verbatim to the audit line and to `hd.on_behalf_of` in PostgreSQL and never interprets it. Anything else answers `400` with `"message":"x-on-behalf-of must be at most 256 printable characters"` (after authentication; without valid credentials the answer is `401`).

**Audit.** Every write request (and every read with `AUDIT_LOG_READS=true`) produces one JSON log line with logger context `Audit`:

```json
{"event":"request","client":"ehr-api","credential":"bearer","onBehalfOf":"urn:user:42","peer":"10.20.0.7","method":"POST","route":"/triples/batch","status":201,"durationMs":35,"committed":true,"batchSize":2,"inserted":2,"failed":0}
```

When a client certificate authenticated the request (`credential: certificate`), the line also names that certificate: `"certificate":{"fingerprint":"3b1f…","notAfter":"2026-10-29T13:10:15.000Z"}`, its SHA-256 fingerprint and its expiry. A `refused` line uses the key `certificate` for two things: next to `credential` (a `400` or `403` of an authenticated client) it is that client's certificate in the same form; without `credential` (a `401`) it is the presented certificate that did not authenticate, `{"subject":…,"fingerprint":…,"error":…}`. Fingerprints in the audit lines (also in `certificate-ignored` lines) are lowercase hex without colons, the form `step certificate fingerprint <file>` prints, so a caller's certificate file compares with them directly; before 2026-10-28 they had Node's `AB:CD:…` form and request lines had no certificate. The [README, "TLS"](../../README.md#tls) lists HD's other log lines that name a certificate, which use the same form. Texts a caller chooses (the CN of a certificate that did not authenticate, an unknown client id, the path of a request that matches no route) are cut to 256 characters, marked `…[truncated]`, and characters that could disguise a line in a log viewer (control characters beyond C0, format characters such as bidirectional overrides, line and paragraph separators) are written as `\uXXXX` escapes, so the line parses to the same values.

The audit lines have a logger of their own, so every `LOG_LEVEL` writes them, `warn` and `error` included. `status` is the answer HD sent or meant to send: a caller that hangs up keeps the status of the answer it did not wait for. A write's line also says whether the write committed (`committed`), which the status cannot tell: a write that committed and then failed to answer (a failed read-back, a lost database connection after the commit) has a `5xx` status and `committed: true`; a dry run has `committed: false`. `false` means that HD saw no `COMMIT` succeed: when the database connection is lost during `COMMIT` itself, the write answers `503` `Database connection lost` and may have committed all the same. A best-effort batch has `committed: true` when any of its items committed. A best-effort batch that stopped because its client closed the connection also has `notProcessed`, the number of items it neither validated nor wrote: `batchSize` is then `inserted` plus `failed` plus `notProcessed`. `peer` is the TCP peer of the connection as HD sees it, taken when the request arrives, in `request`, `refused` and `certificate-ignored` lines: the calling host when nothing forwards in between, otherwise that hop (a container runtime's published port, NAT, a load balancer).

A write that Fastify answers before HD's handler runs, with a body it cannot parse (`400`) or one above `HTTP_BODY_LIMIT_BYTES` (`413`), gets the same line with the client that was authenticated; every request gets one `request` or `refused` line at most (a `certificate-ignored` warning comes in addition, once per connection). A refused request produces a warning `{"event":"refused","status":401,"reason":"wrong-secret","client":"ehr-api",…}` with the reason the response does not reveal. Every transaction of a request sets `hd.client`, `hd.on_behalf_of` and `application_name = hd:<clientId>` in PostgreSQL, local to the transaction (`current_setting('hd.client', true)`, `pg_stat_activity`).

**Database connection.** HD's own connection to PostgreSQL, over TLS with a client certificate, is configuration: [README, "Database connection"](../../README.md#database-connection).

**Health.** `GET /health` stays public and reports what HD enforces:

```json
{"status":"ok","service":"onedb-epd-api","timestamp":"…",
 "database":{"status":"ok","latencyMs":1,
   "ssl":{"mode":"verify-full","serverCertificateNotAfter":"2026-10-24T06:00:00.000Z","clientCertificateNotAfter":"2026-10-24T05:58:00.000Z"}},
 "authentication":{"mode":"enforced"},"tls":{"mode":"required","clientCertificates":"off","notAfter":"2026-10-21T12:00:00.000Z"}}
```

`authentication.mode` is `enforced` or `disabled` (`AUTH_DISABLED=true`: a request without credentials counts as an anonymous client with every scope, while a presented credential is still checked). `tls.mode` is `required` or `off`; `tls.notAfter` is the expiry of the certificate served now (`null` without TLS); `tls.clientCertificates` is `TLS_CLIENT_CERT` (`off`, `optional` or `required`). `database.ssl.mode` is the effective `DB_SSL_MODE` (`disable`, `require` or `verify-full`); `database.ssl.serverCertificateNotAfter` is the expiry of PostgreSQL's certificate at the most recent TLS handshake (`null` before the first one and without TLS); `database.ssl.clientCertificateNotAfter` is the expiry of the client certificate that new connections present (`null` without one). All times are ISO 8601. When the database is unreachable, `/health` answers `503` instead.

**Reserved namespace.** `urn:healthydata:onedb:meta:` is reserved for HD. Until ADR 0002 it held HD's annotation triples, which recorded the RDF term kind and datatype of a stored object; since then HD writes nothing there. A write whose triple has a subject or predicate in it still answers `400` with `"message":"The urn:healthydata:onedb:meta: namespace is reserved for HD's own use"`, for every client, on all three write routes and in a dry run (in a best-effort batch the item fails with that `400`); so does a deletion of such a triple by id.

**Removed: `x-triple-mutation-token`** (2026-10-22). The header and `TRIPLE_MUTATION_TOKEN` were deprecated by client authentication and are gone. HD ignores the header on every route: alone it answers the `401` above, next to a bearer credential it adds no scope. A non-empty `TRIPLE_MUTATION_TOKEN` stops HD at startup with `Invalid environment configuration: TRIPLE_MUTATION_TOKEN: removed: …`, so a forgotten value cannot silently grant nothing; an empty one is ignored. Give the caller a client in `AUTH_CLIENTS` with `triples:transaction` (and `shapes:write` to change shapes) instead. Audit lines written before the removal may show client `triple-mutation-token` with credential `mutation-token`; that id stays reserved.

This removal, and that of `DB_SSL` ([README, "Database connection"](../../README.md#database-connection)), are decisions in the [index](../architecture/README.md).

### DTO validation

The application uses a global `ValidationPipe` with:

- `transform: true`
- `whitelist: true`
- `forbidNonWhitelisted: true`

Consequences for clients:

- known query and body fields are converted to their types
- unknown fields are rejected
- invalid input is returned early as `400 Bad Request`, with a message that names the field:
  - a required component of a triple (`subject`, `predicate`, `object`, and the nested parts of a batch, a transaction, a subject search or a legacy shape) that is missing, or is not an object (an array included);
  - a `value` that is not a string, a number or a boolean;
  - an id in the path of a route or in the query (`tripleId`, `subjectId`, `predicateId`, `objectId`), a `cursor` or a `deleteTripleIds` entry that is not a positive integer written in digits without a leading zero, within PostgreSQL's `bigint` (at most 9223372036854775807).

  These refuse the whole request, a best-effort batch too. An array where an object belongs is refused before the pipe, with its path (`items.0 must be an object`), and so is a body that is itself an array (`Request body must be an object`). A body with an array above its maximum gets the refusal of that maximum first, whatever its items, unless it has more JSON values, or objects and arrays, than its route takes, which is refused before ([Limits of a request](#limits-of-a-request)).

The request mappers then refuse a string with U+0000, which PostgreSQL's text types cannot hold, and a string that is not well-formed Unicode, with a lone surrogate (`\uD800`), which PostgreSQL's driver would store as U+FFFD, another string than the one validated. Both are refused in every part of a component, in the subject search and in a filter value of the query, also when a quoted term writes them as an escape (`\u0000`, `\uD800`); the message names the field. In a best-effort batch that fails only its item. An unexpected error of a batch item is answered as `Unexpected batch mapping error` or `Unexpected batch processing error`, never with its internal text, which goes to the log.

The pipe finds the DTO of a route through decorator metadata. The `tsc` build (`npm run build`, `npm start`), `npm run dev` (`@swc-node/register`) and the tests (SWC through `unplugin-swc`) all emit it, so the same rules apply everywhere. An invalid DTO is rejected before a request mapper runs. What guards this, per runner:

- the tests: the e2e test `rejects invalid DTOs in the global ValidationPipe before a request mapper runs` and `tests/dto-validation-metadata.spec.ts`, both compiled by SWC as the tests are;
- the `tsc` build: `npm run check:build`, which CI runs after `npm run build`. It loads the build's `AppModule` and fails when a whole `@Body()` or `@Query()` parameter does not resolve to a class with validation rules;
- `npm run dev`: `tests/dto-validation-metadata.spec.ts` runs the check of `npm run check:build` from the sources under `@swc-node/register`, the runner of `npm run dev`.
- the running build: the TLS smoke test (`npm run smoke:tls`), which CI runs against the Docker stack, whose HD is the reference image. It sends `GET /triples` with a query field `TripleQueryDto` does not declare and expects the pipe's 400; without the metadata the request would get 200.

The request mappers still check what matters, such as the page limit, as a second line. They turn `limit: null`, which `@IsOptional()` lets through, into the default page, and stay correct for a caller without the pipe.

### Error handling

The global exception filter translates errors into a uniform payload (`ErrorResponseDto` in the OpenAPI document), which the `401` of the pre-parsing authentication and the answer to a path the router refused share:

| Field | Meaning |
| --- | --- |
| `statusCode` | The HTTP status. Always present. |
| `message` | A text for people; its wording may change. Always present. |
| `method`, `path` | The method and the URL of the request as it was sent, its query included. Always present. |
| `timestamp` | When HD answered, in ISO 8601 (UTC). Always present. |
| `code` | The machine-readable reason of an error that has one (below). |
| `retryable` | With `code` on a `503`: whether the same request can succeed when it is sent again. |
| `errors`, `appliedShapeIds`, `truncated` | On the `400` of a write that violates a shape: the report's violations, as in "Validation reports". |
| `index` | On the `400` of an `all-or-nothing` batch with an item that passes the request's schema check and fails before anything is written: the 0-based position of that item in `items`; not on a request that the `ValidationPipe` refuses, whose message names the item by its path (see "Batch Behavior"; since 2026-12-20). |

A field may be added to the payload. `tests/auth/openapi-security.spec.ts` has the filter answer an exception with every detail of `HttpErrorDetails`, the type that `resolveErrorDetails` reads, and fails when the payload's fields differ from those of `ErrorResponseDto`; a detail added to that type fails the typecheck until the test sets it.

The status codes clients should handle:

| Status | Meaning |
| --- | --- |
| `400` | invalid input (also a JSON body that is empty or not valid JSON, nested more than 32 levels of objects and arrays deep, with more JSON values or more objects and arrays than its route takes by the settings or an object of more than 32 members, `{}` or `null`, or an array, string, number or boolean where an object is expected), the item of an `all-or-nothing` batch that fails (`index`), a SHACL violation (`errors`, `appliedShapeIds`), an invalid shapes graph (`code: InvalidShapesGraph`) or an invalid `x-on-behalf-of` |
| `401` | missing, malformed, unknown or wrong client credentials (always `Authentication required`, with `WWW-Authenticate: Bearer`) |
| `403` | a valid client without the required scope; the message names it (`<scope> scope required`) |
| `404` | a triple (`GET /triples/:tripleId`) or a subject's `valueList` record (the routes under `/validation/subjects/:subjectValueListId`) that does not exist |
| `408` | a request whose headers and body did not arrive within `HTTP_REQUEST_TIMEOUT_MS`; Node answers it and closes the connection |
| `409` | `POST /triples/transaction` with missing or duplicated delete IDs, or a stale `expectedStateHash` |
| `413` | a request body above `HTTP_BODY_LIMIT_BYTES` |
| `415` | a request body of a media type HD does not parse: a `Content-Type` other than `application/json`, `text/plain` or `application/x-www-form-urlencoded` (parameters such as `charset` aside). The media type is compared exactly, so `application/json-patch+json` is refused. |
| `503` | validation could not complete (`code`: `ValidationEngineFailure`, `ValidationTimeout`, `ValidationResourceLimit` or `ValidationWorkLimit`, `retryable: false`; see "Validation reports"); nothing is written. A limit on waiting was exceeded (see [Limits on waiting](#limits-on-waiting)): no pooled connection within `DB_POOL_ACQUIRE_TIMEOUT_MS` or PostgreSQL unreachable (`DatabaseUnavailable`, `retryable: true`), the validation lock not free within `DB_LOCK_TIMEOUT_MS` (`LockTimeout`, `retryable: true`; another lock that is not free in time answers the same code with `Timed out waiting for a database lock`), a statement cancelled after `DB_STATEMENT_TIMEOUT_MS` (`StatementTimeout`, `retryable: false`); a transaction that answers one of these is rolled back. Also `Database connection lost`, without a `code`, when the PostgreSQL connection of the request's transaction ends (PostgreSQL restarts or fails over, its backend is terminated, the network connection is reset), or when PostgreSQL's reply to a statement of a transaction or a read has not come within `DB_STATEMENT_TIMEOUT_MS` plus five seconds and HD ends the connection: the transaction is not committed, unless the connection ended during `COMMIT` itself, which the client cannot tell; a retry opens a new connection. `POST /triples` and an `all-or-nothing` `POST /triples/batch` with `includeItems` read the written triples after the commit, so their `503` can follow a committed write; sending the same request again stores each triple once. `GET /health` answers `503` `Database is unavailable` when its own connection cannot reach PostgreSQL or its reply has not come within that limit |

Each operation of the OpenAPI document lists the statuses it can answer, each with the error payload: `400` on every protected route, as an invalid `x-on-behalf-of` answers it before the handler; `401` and `403` on every protected route; `404` on `GET /triples/:tripleId` and the routes under `/validation/subjects/:subjectValueListId`; `409` on `POST /triples/transaction`; `413` and `415` on every `POST`, whose body Fastify parses before the handler, also on a route that reads none (the body of a `GET` is not parsed); `503` on every operation, as each uses the database (`GET /validation/capabilities` with incremental validation on). `408`, `431` and a `500` are not listed.

Validation errors can also return extra fields: `errors`, `appliedShapeIds` and `truncated` (see "Validation reports"). An error with a machine-readable reason returns it in `code`; a `503` with a `code` also has `retryable`; this lets clients distinguish, for example, an exceeded triple limit (`ValidationResourceLimit`) from a validation timeout (`ValidationTimeout`) without relying on the message text. For client software this is the recommended error shape to integrate against.

The filter's own log lines name the route pattern of the request, not its URL, which can carry data values. For a request that matches no route they name its path without the query string, cut to 256 characters; so do the audit lines. It logs a `5xx` that HD answers as a warning, with its message cut to 256 characters; an unexpected error with its stack as an error; and a request Fastify refused before HD's handler (an empty or invalid JSON body, a wrong `Content-Length`, one above the limit, an unsupported media type) as a warning with the error code only (for example `FST_ERR_CTP_INVALID_JSON_BODY`), written by an `onError` hook that sees Fastify's own error. Such a request is answered with Fastify's fixed text as `message` (for example `Unsupported Media Type`), never with text the caller sent; a `413` answers `Request body is too large.` A body nested more than 32 levels deep (`MAX_BODY_DEPTH`; HD's deepest body nests six) is refused after parsing and before the `ValidationPipe`, which walks a body recursively, with a `400` and a warning with the code `HD_BODY_TOO_DEEP`; so is a body with more JSON values (`HD_BODY_TOO_MANY_VALUES`) or more objects and arrays (`HD_BODY_TOO_MANY_CONTAINERS`) than its route takes by the settings, and one with an object of more than 32 members (`MAX_OBJECT_MEMBERS`, `HD_BODY_TOO_MANY_MEMBERS`). A path that Fastify's router cannot decode (an invalid percent-encoding, `FST_ERR_BAD_URL`) never reaches the hooks; HD answers it through Fastify's `frameworkErrors`: without valid credentials with the same `401`, otherwise with a `400` whose `message` is the status text (`Bad Request`), and the same warning line. A request that Node's HTTP parser refuses (a malformed request line, a raw control byte in the path, headers above Node's limit) never becomes a request HD sees: Node and Fastify answer it with their own `400` or `431`. Characters that could disguise a line in a log viewer are written as `\uXXXX` escapes, as in the audit lines. A stack's first line, the error's message, which can quote a caller's value (one PostgreSQL refused, for example), is escaped completely and cut to 256 characters; only the frames below it keep their line breaks. `DatabaseService` logs the stacks of PostgreSQL errors the same way, a failed `ROLLBACK` included; a log line that has only an error's message, such as one about a certificate reload, escapes it completely and cuts it to 256 characters, and a certificate's subject is escaped too. That PostgreSQL's message stays in the log, rather than only its SQLSTATE, is [ADR 0003](../architecture/adr-0003-postgresql-message-in-logs.md).

### Swagger And OpenAPI

The API layer publishes its contract through Swagger, without credentials:

- UI: `/docs`
- JSON: `/docs/openapi.json`

Every operation declares a schema for its success response and the error statuses HD answers with its error payload (not `408`, `431` or a `500`), each with that payload (`ErrorResponseDto`, see "Error handling"); `tests/auth/openapi-security.spec.ts` holds the statuses of each operation, so a new route fails it until they are listed, and checks that every reference of the document resolves (since 2026-12-20, [#130](https://github.com/SynArch-NL/HealthyData/issues/130): before, `GET /health`, `POST /triples/transaction` and `GET /validation/capabilities` had no success schema, and no operation declared `409`, `413`, `415`, `503` or the payload).

The document declares the `bearer` security scheme (`http`, `bearer`) and requires it on every operation except `/health`; each protected operation lists its scopes in `x-required-scopes` and names them in its description, documents the optional `x-on-behalf-of` header and the `401` and `403` answers. No operation lists the `x-triple-mutation-token` header, which was removed on 2026-10-22. Client certificates are described in the `bearer` scheme's description and the document's description, not as a security scheme of their own: the document is OpenAPI 3.0, which has no `mutualTLS` scheme type (OpenAPI 3.1 has), and a certificate is a property of the connection, not of an operation.

Other projects can use this OpenAPI description for:

- client generation
- contract testing
- mock servers
- documentation in integration portals

## Guidelines For Reuse In Other Projects

When this API serves as the basis for other software, these are the main design agreements to keep:

- keep the public routes generic and triple-oriented
- place domain-specific interpretation above the core API, not inside it
- let controllers manage only HTTP contracts and mapping
- centralize input normalization in request mappers
- keep storage details in infrastructure services and repositories
- use the same error shape and OpenAPI publication as the contract for clients

## Glossary

The names that the documents of this repository use, where one could be misread.

| Name | Meaning |
| --- | --- |
| HD | Trilibre, called HealthyData until December 2026: this API, and a process that serves it. "An HD instance" is one such process; several may serve one database. |
| OneDB | The PostgreSQL schema that HD stores its data in, `sql/OneDB Postgres.sql`: the typed value tables (`dt*`) with their lookup tables, `valueList`, `Triples` and the datatype catalog `dataTypes` ([core-api-boundaries.md](../architecture/core-api-boundaries.md#onedb-schema-objects-in-use) lists them). HD takes the schema as given, "the existing OneDB schema", and adds a table only as [ADR 0002](../architecture/adr-0002-one-table-per-rdf-term-kind.md) allows. |
| core | The core API is HD itself: the generic layer of triples, typed values and validation, below the applications that give the triples a meaning ([core-api-boundaries.md](../architecture/core-api-boundaries.md)). SHACL Core is another thing: the part of SHACL without SPARQL that HD validates with. |
| client | A service that calls HD, with an entry in `AUTH_CLIENTS`: an id, its scopes, and the hash of a secret or the subject of a client certificate. HD authenticates clients, not people; the person a client acts for is the end user of `x-on-behalf-of`. |
| dataset | All the triples of the store, data and shapes together: what a full validation and `POST /validation/dataset` read. HD has no endpoint family for one kind of data. |
| validation | The SHACL Core validation of the dataset against the stored shapes, by `CoreValidationService`: in a write, a dry run, an audit or a legacy subject route. A full validation reads the whole dataset, an incremental one only what a write can affect. The DTO validation of a request is another thing: the `ValidationPipe` refuses malformed input with `400` before it reaches a service. |
| audit | Two things. The audit of the dataset is `POST /validation/dataset`, a full validation that writes nothing; the legacy `POST` subject routes validate as an audit does. An audit line is the JSON log line with logger context `Audit` that HD writes for each write, each refused request and, with `AUDIT_LOG_READS=true`, each read; a `certificate-ignored` warning goes on the same channel ([Authentication, scopes and TLS](#authentication-scopes-and-tls)). |
| transaction | A PostgreSQL transaction: every write runs in one, under the validation lock. `POST /triples/transaction` is the route that deletes and inserts exact triples in one transaction, with a dry run and a state hash. |
| mutation | A write: a request that inserts or deletes triples, on `POST /triples`, `POST /triples/batch` or `POST /triples/transaction`. `SHACL_MUTATION_TIMEOUT_MS` bounds the validation of a write, and `mutationTimeoutMs` reports it. |
| touches the shapes | Two rules. For the `shapes:write` scope, a triple touches the shapes as [Authentication, scopes and TLS](#authentication-scopes-and-tls) defines it, which leaves out RDF lists in data and `rdfs:subClassOf`. For incremental validation, a write touches the shapes by a wider rule, which also counts every RDF list, `rdfs:subClassOf` and `owl:imports` ([Incremental SHACL validation](../architecture/incremental-validation.md#when-to-validate-in-full-after-all)); such a write validates in full. |
| `dataTypeId`, `datatypeId` | `dataTypeId` (upper-case T) is the id of a typed value table in the catalog `dataTypes`: a column of `valueList`, and a field of every value in a response. `datatypeId` (lower-case t) is a column of `dtTypedLiteral`: the id of the literal's datatype IRI in the lookup table `literalDatatypes`. A response gives that IRI as `datatype`. |
| legacy | Two things. The legacy input form of a triple, `{type, value}`, with its type names such as `uri` and `numeric`, stays beside the RDF term form, as the standing decisions record; the OpenAPI document prefers the RDF term form for new clients ([standing decisions](../architecture/standing-decisions.md#the-legacy-triple-input-form-stays)). The legacy JSON shape routes under `/validation/subjects` stay for existing clients, on the same engine ([Legacy JSON shape adapters](#legacy-json-shape-adapters)). |
| metadata | The RDF term fields of a value in a response, `rdfTermType`, `rdfDatatype` and `rdfTerm`, which `includeMetadata=false` leaves out. Until ADR 0002, HD also wrote annotation triples in `urn:healthydata:onedb:meta:`; since then it writes none there, and the namespace stays reserved. |
