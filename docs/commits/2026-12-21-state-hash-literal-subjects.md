# The state hash of a transaction covers every triple of a literal subject

## Summary

Issue [#258](https://github.com/SynArch-NL/HealthyData/issues/258). `POST /triples/transaction` protects a commit with the state hash of its dry run. Since #257 the hash read the graphs of the touched subjects with the reader of incremental validation, in both modes, and that reader finds a literal by its value. Two kinds of literal subject, which only an older HD or SQL outside the API can store, are not found that way:

- a `dtDateTime` with more than three fraction digits, which reads back as the term of another value;
- a literal in a table that does not fit its datatype, such as `"7"^^xsd:integer` in `dtTypedLiteral`.

Their triples were left out of the hash, so a concurrent change to them did not make a dry run stale. With the steps of the issue, the commit of client A answered `200` on `main` for both kinds, in both validation modes.

Now a transaction that touches a literal subject reads the whole dataset for its hash, as a full validation reads it, in both modes, and the hash keeps every triple whose subject is that term. A transaction that touches only IRI subjects reads their graphs by their IRIs, as before, and its hash is unchanged.

## Changes included

- **`src/infrastructure/onedb-triples/triple.service.ts`:** `touchedGraphs` reads the graphs by IRI when every touched subject is an IRI, and the whole dataset otherwise. Before, it read the whole dataset only when the lookup of a literal threw `UnreadableNode`. In full validation a dry run still validates with that read.
- **Tests:**
  - `tests/literal-nodes.e2e-spec.ts`: the steps of the issue for both kinds of subject, stored as SQL outside the API stores them, in both validation modes, and for a third case: X's subject `7` in `dtInteger`, which the lookup finds, and Y's `"7"^^xsd:integer` in `dtTypedLiteral`, one term in two forms. Client A's commit answers `409` `Touched subject graphs have changed`; the `stateHash` of client B's commit is the hash of a new dry run of A, which then commits. Without the change, all six cases answer `200`.
  - `tests/core-transaction.e2e-spec.ts`: the test of the transaction's reads of the whole dataset runs in both validation modes, with an application for each, and checks the hash of IRI subjects against a SHA-256 that the test computes itself, for the dry run and for the commit. It passes on `main`. Reading the whole dataset for IRI subjects fails it in both modes, and so does a change of the form of the hash.
- **Documents:** "Lookup" in `docs/architecture/incremental-validation.md`, the Remarks of `docs/commits/2026-12-19-triple-repository.md`, and AGENTS.md ("SHACL validation", what a transaction reads).

## Verification

- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 2,061 tests passed, 119 files.
- `npm run check:mutations`: 16 of 16 mutations rejected.
- The own review (two reviewers, correctness and edge cases; tests, documents and security; then a check of each finding) found no P0 or P1, and the fix correct. Fixed: the decision is a row of the decision index (P2); the cost paragraph of these Remarks names what is new in each mode and the limit's count before the change, which `docs/architecture/incremental-validation.md` ("Triple limit") says too; the Remarks no longer say that an incremental commit covers the gap; and that document says that every literal subject makes the hash read the whole dataset (P3s). The count before the change stays, P3: it matters only in the band from the limit to the limit plus a transaction's deletions.

## Remarks

- **The whole dataset, not the id of the stored value.** The issue names reading a literal subject's graph by the id of its stored value (its `valueList` id) as one way. That finds the triples of the value that a deleted triple names, but not those of another stored value that reads back as the same term: SQL outside the API can store `"7"^^xsd:integer` in `dtTypedLiteral` and in `dtInteger`, or two dateTimes that differ below the millisecond, and a full validation sees the triples of both as those of one node. Only the whole dataset holds all of them. A literal subject comes only from a deletion, as an insert's subject is an IRI (ADR 0009), and only an older HD or SQL outside the API stored one: the deletions of `docs/operations/terms-outside-the-iri-rules.md` are the expected case.
- **What it costs.** A transaction with a literal subject reads the whole dataset for its hash once in a dry run and twice in a commit, before and after it writes, within `SHACL_MAX_DATA_TRIPLES` (`503` `ValidationResourceLimit` above it). Before, only a literal that the parse refuses (`UnreadableNode`) made the hash read the whole dataset; for the two cases of the issue, which the lookup did not find without an error, and for a literal subject that it found, the read is new, in both modes. In full validation a dry run validates with that read, so it reads the dataset once as before, and a commit reads it a third time to validate, where it read it once; a stale commit reads the whole dataset before its `409` (about 1.35 s at 200,000 triples, against 4 ms for IRI subjects). In incremental validation, the hash reads it where nothing did. In both modes the read counts the stored triples, before the change, against `SHACL_MAX_DATA_TRIPLES`: a dry run that would bring a store just above the limit below it by deleting the triples of a literal subject answers `503`, where incremental validation counted the planned dataset.
- **Hashes of literal subjects.** The hash of a literal subject that the lookup found is the same as before, unless another stored value reads back as the same term: its triples count now too. The hash of a subject that the lookup did not find now has its triples. A dry run's hash from before this change can then answer `409`; a new dry run gives the current one.
- **The reads of incremental validation stay as they are.** The issue leaves open whether they should read such subjects otherwise too. They read a literal subject by its value, as any other literal node, so these cases can still give incremental validation fewer triples than a full validation sees ("Lookup" in `docs/architecture/incremental-validation.md`). Reading subjects otherwise would not close that for a literal object that a path reaches, and the forms come only from SQL outside the API. A full validation reads the whole dataset and sees them; an incremental commit validates with the same reads by value, so the gap stays there. The decision index records this.
