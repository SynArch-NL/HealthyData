# Validation tells a literal from an IRI of the same spelling

## Summary

Issue [#124](https://github.com/SynArch-NL/HealthyData/issues/124). Incremental validation identified a node by its value and resolved every node as an IRI, so a literal could be neither a focus node nor a step on a path. The validation worker's shape check matched the object of `rdf:type` by value. With `SHACL_INCREMENTAL_VALIDATION=true`, two writes that a full validation refuses were accepted:

- `ex:b ex:email "not-an-address"` under `sh:targetObjectsOf ex:email; sh:pattern "@"`;
- a second item with a taken literal id under `sh:path (ex:id [sh:inversePath ex:id]); sh:maxCount 1`.

The stored dataset then failed at the next full validation, far from its cause. In both modes, a literal that spells a SHACL class (`"…#PropertyShape"` on a shape that another shape names, `"…#SPARQLConstraint"` anywhere) was judged as that class. In full mode that gave a misleading `400`. Incrementally the triple was accepted, and every later full validation answered `400`.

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
- `src/infrastructure/onedb-triples/triple.service.ts`: the transaction reads the touched subjects by term. In incremental mode the state hash now covers the triples of a literal subject.
- Tests:
  - `tests/validation/incremental-equivalence.spec.ts`:
    - The random generator puts literals on the predicates that shapes target or follow, spelled like the IRIs of the nodes and classes.
    - Four new templates: a path through a literal value back to the other nodes that have it, two literal object targets, and a literal target node.
    - Dedicated cases: object targets, the uniqueness idiom, a literal target node, and targets that only share their spelling with a focus node.
  - `tests/validation/core-validation.spec.ts`: a literal that spells `sh:PropertyShape`, `sh:NodeShape` or a refused class is data, and the IRI is still refused.
  - `tests/validation/literal-nodes.spec.ts` (new): `literalStorageInput`, and the fallback to a full validation for a written and a planned change.
  - `tests/literal-nodes.e2e-spec.ts` (new), in both modes:
    - the steps of the issue, written and in a dry run;
    - the uniqueness idiom on the single, batch and transaction routes;
    - literals that spell SHACL classes;
    - a stale hash of a literal subject (`409`);
    - a stored literal of every datatype found by its term and not as an IRI of its spelling;
    - a decimal that SQL outside the API stored as `1.50`, which the database finds for `1.5` as well.
  - `tests/pg-client-concurrency.e2e-spec.ts`: the reader's calls pass terms.
- `docs/architecture/incremental-validation.md`: a section "Literals as nodes", the new reason to validate in full, and the evidence.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16.
- Each part of the change was undone on its own, with the new tests run against it:

  | Change undone | Failing tests |
  | --- | --- |
  | A literal object is no anchor (`affectedFocusNodes`) | 9, among them the random cases (seed 202) and the issue's steps in incremental mode |
  | `focusSubgraph` follows only IRI objects | the random cases (seed 3494) |
  | The worker's focus filter compares spelling | the two cases of a target that only shares its spelling with a focus node |
  | `isType` compares by value | 8: the shape check cases and the e2e case of literal classes |
  | The reader looks up no literals | 4 e2e cases |
  | The state hash reads IRI subjects only | the stale hash of a literal subject in incremental mode |
  | The reader keeps every row the database finds | the decimal stored outside the API, as subject and as object |

## Remarks

- Literals as subjects or predicates wait for the decision of #123. The reader finds a literal subject like an object. Nothing else changes for them: the report still names a focus node only by its value, and the `/validation/subjects/:id/resolved` filter compares the subject by value.
- A stored literal reads back in a form that the storage mapping accepts, so the fallback for an `UnreadableNode` is a safeguard; a unit test exercises it.
- The own review is still to come.
