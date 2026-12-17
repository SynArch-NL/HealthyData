# ADR 0002: One typed value table per RDF term kind

- Status: accepted (2026-10-26)
- Date: 2026-10-26
- Related: `core-api-boundaries.md`, `docs/api/api-layer.md`, `sql/OneDB Postgres.sql`
- Supersedes: the annotation triples in `urn:healthydata:onedb:meta:` (2026-04, `persistObjectSemantics`)

## Context

OneDB stores every value once, in a typed value table (`dt*`), and `valueList(dataTypeId, valueId)` names the table and the row. The original thirteen tables were chosen by PostgreSQL value type, not by RDF term: `dtString` held IRIs, `xsd:string` literals and `xsd:anyURI` literals alike, and a read decided what a stored string was by looking at it (an absolute IRI, or else a string). Where that guess was wrong, the write stored annotation triples next to the data (`urn:healthydata:onedb:meta:triple:<id>:object`, `rdf-term-kind`, `rdf-datatype`), and every reader merged them back.

That design cannot keep distinct RDF terms apart. `Triples` is unique on `(subjectId, predicateId, objectId)`, and the IRI `<https://x>`, the string `"https://x"` and the literal `"https://x"^^xsd:anyURI` all resolved to the same `valueList` row, so on one subject and predicate they collapsed into one triple, and the second write silently changed what the first one meant. Language-tagged literals (`rdf:langString`) would have added a fourth term to the same row. The annotation triples also cost extra queries on every read, counted against the validation limits, and could not be filtered on at the database level: whether a value is an IRI, which datatype a literal has, or which language it carries was not a column.

## Decision

Each RDF term kind, and each literal datatype without a value table of its own, gets its own typed value table. The kind of a stored term follows from its table and is never inferred from the value or recorded next to it.

| `dataTypeId` | Table | Holds |
| --- | --- | --- |
| 1–10, 12, 13 | unchanged | numbers, dates and times, booleans, binary |
| 11 | `dtString` | `xsd:string` literals only |
| 14 | `dtIri` | IRIs |
| 15 | `dtTypedLiteral` | literals of a datatype without a table of its own: the lexical form with a `datatypeId` into `literalDatatypes`; `xsd:anyURI` today |
| 16 | `dtLangString` | language-tagged literals: the lexical form with a `languageTagId` into `languageTags` |

`literalDatatypes` and `languageTags` are lookup tables (an id and a unique value), filled on write. A value is unique within its table, or within its qualifier (datatype or language) in a table that has one; for the long texts of the qualified tables the unique index covers `(qualifier, md5(value))`.

Rules that follow:

1. A datatype with a native value table (the numbers, dates and times, boolean, hexBinary, string) is stored there and nowhere else. Every other datatype is a typed literal in `dtTypedLiteral`. The two never overlap, so `"1"^^xsd:integer` and a future `"1"^^xsd:nonNegativeInteger` are different values.
2. A legacy `type: "uri"` input, the term `<...>` and `termType: "iri"` are IRIs and go to `dtIri`. `xsd:anyURI` is a literal and goes to `dtTypedLiteral`.
3. Reads and SHACL validation take the term kind, datatype and language from the table. The annotation triples are gone; `urn:healthydata:onedb:meta:` stays reserved (API writes into it answer `400`), so nothing can masquerade as HD's own records.
4. `sql/OneDB Postgres.sql` migrates a database from before this decision once, in the same idempotent run that applies the schema: IRIs to `dtIri`, `xsd:anyURI` literals to `dtTypedLiteral`, annotation triples removed. The kind of a term is decided per use of a value, by its annotation or, without one, by the same absolute-IRI check the API read with. A value whose uses all agree keeps its `valueList` id. Since 2026-12-17 every database in use has had this conversion and the file no longer has it ([#155](https://github.com/SynArch-NL/HealthyData/issues/155)): it refuses a database from before this decision. Such a database, an old backup for example, first gets the file of commit `ae4abce`, the last one with the conversion, applied as `onedb_owner`, or as the superuser and then followed by the two role files, which hand the new tables to `onedb_owner`. No version of the file converts a database from before 16 April 2026, whose tables have other names.

## Consequences

- The storage constraint in `AGENTS.md` changes from "the 13 dt tables" to the tables above plus the two lookup tables. New term kinds (blank nodes, if ever) and new datatypes are additive: a new table or a lookup row, never a move of existing rows.
- API responses name the new tables in `dataType` and `dataTypeId`; an IRI is `dtIri`/`14`, no longer `dtString`/`11`. `rdfTermType`, `rdfDatatype` and `rdfTerm` do not change. The OpenAPI document changes accordingly.
- Reads no longer look up annotations per triple, so expanding a page is one read of its values whatever the metadata setting.
- Consumers that apply the schema only through PostgreSQL's init on an empty volume must apply it on every start, like the schema file assumes, or run it once by hand on a kept database. A consumer with SQL of its own against `dtString` or `dataTypeId = 11` for IRIs must follow the split.
- Filtering at the database level becomes a column comparison: `"dataTypeId" = 14` for IRIs, `"datatypeId"` for a datatype, `"languageTagId"` for a language.

## Not decided here

- Accepting more datatypes in `dtTypedLiteral` (`xsd:duration`, `xsd:gYear`, `rdf:HTML`, …) needs input validation per datatype, not a schema change.
- Blank nodes keep HD's position: every node has an IRI; the structural nodes of SHACL lists and paths are treated as blank nodes by the validator.
- The base direction of RDF 1.2 (`"x"@ar--rtl`) would be a nullable column on `dtLangString`.
