# Validation tells a literal from an IRI of the same spelling

## Summary

Issue [#124](https://github.com/SynArch-NL/HealthyData/issues/124). Incremental validation identified a node by its value and resolved every node as an IRI, so a literal could be neither a focus node nor a step on a path. The validation worker's shape check matched the object of `rdf:type` by value. With `SHACL_INCREMENTAL_VALIDATION=true`, two writes that a full validation refuses were accepted:

- `ex:b ex:email "not-an-address"` under `sh:targetObjectsOf ex:email; sh:pattern "@"`;
- a second item with a taken literal id under `sh:path (ex:id [sh:inversePath ex:id]); sh:maxCount 1`.

The stored dataset then failed at the next full validation, far from its cause. A literal that spells a SHACL class (`"…#PropertyShape"` on a shape that another shape names, `"…#SPARQLConstraint"` anywhere) was judged as that class, which gave a misleading `400`. On a data node such a triple was accepted incrementally, after which every full validation answered `400`.

A node is now a term: its kind and value, and a literal's language or else its datatype (`termKey`). Focus nodes, anchors, path steps, the reader and the worker's focus filter all work with terms. The worker compares `rdf:type` objects by term kind.

## Changes included

- `src/validation/shacl/core-incremental.ts`:
  - `termKey`, `isIri` and `uniqueTerms`.
  - `GraphReader` takes term nodes.
  - `affectedFocusNodes` returns terms. A literal object of an inverse read is an anchor, and a path step can reach a literal.
  - `focusSubgraph` follows literals too.
  - `UnreadableNode`: a literal that the reader cannot look up.
- `src/validation/shacl/core-dataset.ts`:
  - The reader finds an IRI by its IRI and a literal by the value the storage mapping writes for it. That is the lookup a write makes to reuse a value: `literalStorageInput`, the inverse of `storedTerm`, through `ValueLookupService.findMatchingValueListIdsOfEach`.
  - It keeps only the triples whose term is the one asked for, because the database compares values and RDF compares terms.
  - `CoreDatasetRepository` injects `ValueLookupService`.
- `src/validation/shacl/core-validation.service.ts`:
  - The focus nodes go to the worker as terms.
  - A change with an `UnreadableNode` validates in full.
- `src/validation/shacl/core-worker-source.ts`:
  - The focus filter compares terms (`keyOf`).
  - The property shape, node shape and refused class checks compare `rdf:type` objects by term kind (`isType`).
- `src/validation/shacl/core-read-patterns.ts`: `analyzeShapes` takes a subject as a shape for its `rdf:type` only when the type is an IRI, as the worker does.
- `src/infrastructure/onedb-triples/triple.service.ts`:
  - The transaction reads the touched subjects by term, so in incremental mode the state hash covers the triples of a literal subject.
  - A literal subject that cannot be looked up is found in the whole dataset instead, as full validation reads it.
- `stateHash` (`core-dataset.ts`) selects a subject's triples by term, so both modes hash the same graphs. It still names the subjects by value, so the hash of IRI subjects is the one `main` gave. In full mode a write to the IRI of a literal subject's spelling no longer makes a dry run of that literal subject stale.
- Tests:
  - `tests/validation/incremental-equivalence.spec.ts`:
    - The random generator puts literals on the predicates that shapes target or follow, spelled like the IRIs of the nodes and classes.
    - Four new templates: a path through a literal value back to the other nodes that have it, two literal object targets, and a literal target node.
    - Dedicated cases: object targets, the uniqueness idiom, a literal target node, a planned path through a literal value, and targets that only share their spelling with a focus node.
  - `tests/validation/core-validation.spec.ts`:
    - A literal that spells `sh:PropertyShape`, `sh:NodeShape` or a refused class is data, and the IRI is still refused.
    - The state hash of a subject term leaves out a literal or IRI of the same spelling.
  - `tests/validation/literal-nodes.spec.ts` (new): `literalStorageInput`, and the fallback to a full validation for a written and a planned change.
  - `tests/literal-nodes.e2e-spec.ts` (new), in both modes:
    - the steps of the issue, written and in a dry run;
    - the uniqueness idiom on the single, batch and transaction routes;
    - literals that spell SHACL classes, written and in a dry run;
    - a stale hash of a literal subject (`409`), and no stale hash for a write to the IRI of its spelling;
    - a transaction on a literal subject that cannot be looked up (a float stored as infinity): `200` for its dry runs, `409` once it has gone stale;
    - a stored literal of every datatype found by its term and not as an IRI of its spelling;
    - a decimal that SQL outside the API stored as `1.50`, which the database finds for `1.5` as well.
  - `tests/pg-client-concurrency.e2e-spec.ts`: the reader's calls pass terms, and literal nodes of three value tables run under the one-query-at-a-time monitor.
- `docs/architecture/incremental-validation.md`: a section "Literals as nodes", the new reason to validate in full, and the evidence.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 72 files, 791 tests, with `main` merged in.
- Each part of the change was undone on its own, with the new tests run against it:

  | Change undone | Failing tests |
  | --- | --- |
  | A literal object is no anchor (`affectedFocusNodes`) | 9, among them the random cases (seed 202) and the issue's steps in incremental mode |
  | `focusSubgraph` follows only IRI objects | the random cases (seed 3494) |
  | The worker's focus filter compares spelling | the two cases of a target that only shares its spelling with a focus node |
  | `isType` compares by value | 8: the shape check cases and the e2e case of literal classes |
  | The reader looks up no literals | 6 e2e runs: every datatype and the decimal `1.50` in both modes, the uniqueness idiom and the stale literal-subject hash in incremental mode |
  | The planned reader finds only IRI objects | the planned path through a literal value |
  | `stateHash` selects by value | the hash unit test, and the stale literal-subject hash in full mode |
  | The transaction does not fall back for an unreadable literal subject | the float subject case in incremental mode (`500`) |

  Taking a subject as a shape for a literal `rdf:type` in `analyzeShapes` again changes no verdict: an extra root only adds reads, or a fall back to full validation. No test fails for it.
  | The state hash reads IRI subjects only | the stale hash of a literal subject in incremental mode |
  | The reader keeps every row the database finds | the decimal stored outside the API, as subject and as object |

## Remarks

- Literals as subjects or predicates wait for the decision of #123. The reader finds a literal subject like an object. Nothing else changes for them: the report still names a focus node only by its value, and the `/validation/subjects/:id/resolved` filter compares the subject by value.
- Some stored literals read back in a form that the storage mapping refuses. A float beyond the float range is stored as infinity and reads back as `"Infinity"` ([#182](https://github.com/SynArch-NL/HealthyData/issues/182)); older versions or SQL outside the API can have written dates the mapping does not take. A write that reaches such a literal validates in full, and a transaction with such a literal subject reads the whole dataset for its hash.
- A `dtDateTime` value reads back with three fraction digits. A value with more, which only SQL outside the API stores, is not found by its term, and the two modes can then differ ([#140](https://github.com/SynArch-NL/HealthyData/issues/140)).
- Own review: one reviewer each for correctness and edge cases, security and resource use, and tests and documentation, each finding then checked by a separate refuter. Confirmed and fixed:
  - **A transaction answered `500` on a literal subject that cannot be looked up** in incremental mode, a regression. It now finds the subject in the whole dataset. A refuter lowered it to P3 and refuted that the error was logged unbounded.
  - **The two modes hashed a literal subject differently;** `stateHash` selects by term now.
  - **The claim that every stored literal reads back in an accepted form** was wrong; the documentation names the cases and their effect.
  - **Tests were missing** for a planned path through a literal value, for a dry run of step 4, and for literal lookups under the query monitor.
  - **The count and wording of this note and of the tests were off.**

  The dateTime precision stays a known gap (#140), and the float overflow is #182.
