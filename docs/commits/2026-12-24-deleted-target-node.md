# Incremental validation checks a target node that loses its last triple

## Summary

Issue [#74](https://github.com/SynArch-NL/HealthyData/issues/74). With `SHACL_INCREMENTAL_VALIDATION=true`, a write that deleted the last triple of a node that a shape names with `sh:targetNode` was accepted, also when the shape asks for a triple, such as with `sh:minCount 1`. A full validation refuses that write. The stored dataset then no longer conformed, and the next full validation refused every write.

The subgraph that such a write validates is empty, and shacl-engine skips every shape on an empty data graph (`ShapeValidator`). The worker now gives the engine one triple in that case, which says nothing: its subject and object are a blank node, which no focus node is and no path from one reaches. An empty subgraph means that the dataset has nothing that the focus nodes read, so the result is that of a full validation.

## Changes included

- `src/validation/shacl/worker/validate.ts`: the data graph of an incremental validation without triples.
- `tests/validation/incremental-equivalence.spec.ts`:
  - a target node that loses its last triple, for eight constraints, of which six give an error; and a literal target node.
- `tests/incremental-orchestration.e2e-spec.ts`: the steps of the issue against the database, for the dry run and the commit; and a target node without a triple, after another instance deleted a triple that this one keeps with its shapes.
- `docs/architecture/incremental-validation.md`, and the rule in AGENTS.md, which named this as the known difference.

## Verification

- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 2,469 tests passed, 133 files, with `main` merged in. `npm run check:mutations`: 16 of 16 mutations rejected.
- Seven of the nine new cases, and the test of the issue's steps against the database, fail without the change. The other two are shapes that no deletion violates. The two cases with a second instance fail with the first version of this change.
- **The independent review:** three reviewers (correctness and edge cases; security; tests and documentation), and a fourth who tried to refute each finding and judged the fixes before they were made.
  - **One P2, fixed.** The first version validated against the graph of the shapes that the instance keeps. With them it keeps every triple of a class with `rdfs:subClassOf`, and the fingerprint leaves out those that decide no shape, so another instance can have deleted one. An inverse path then read a triple that was gone, which accepted an invalid write or refused a valid one. Two reviewers found it apart from each other.
  - **Two P3s, fixed:** two shapes in the random test that never gave the case they were added for, and texts: a count and a list in the document, and a comment.
  - **No difference** from a full validation in a random test of this review, over changes that delete everything about target nodes: 9,433 changes with this version, of which 6,470 gave an empty subgraph and 184 of those a violation.

## Remarks

- A dataset that such a write left behind shows in `POST /validation/dataset`.
