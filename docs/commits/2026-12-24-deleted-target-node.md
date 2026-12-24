# Incremental validation checks a target node that loses its last triple

## Summary

Issue [#74](https://github.com/SynArch-NL/HealthyData/issues/74). With `SHACL_INCREMENTAL_VALIDATION=true`, a write that deleted the last triple of a node that a shape names with `sh:targetNode` was accepted, also when the shape asks for a triple, such as with `sh:minCount 1`. A full validation refuses that write. The stored dataset then no longer conformed, and the next full validation refused every write.

The subgraph that such a write validates is empty, and shacl-engine skips every shape on an empty data graph (`ShapeValidator`). The worker now validates against the graph of the shapes in that case. The stored dataset holds those triples as well, and none of the data, so the result is that of a full validation.

## Changes included

- `src/validation/shacl/worker/validate.ts`: the data graph of an incremental validation without triples.
- `tests/validation/incremental-equivalence.spec.ts`:
  - a target node that loses its last triple, for eight constraints, of which six give an error; and a literal target node;
  - the random test has two shapes with an IRI as target node.
- `tests/incremental-orchestration.e2e-spec.ts`: the steps of the issue against the database, for the dry run and the commit.
- `docs/architecture/incremental-validation.md`, and the rule in AGENTS.md, which named this as the known difference.

## Verification

- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 2,455 tests passed, 133 files.
- Seven of the nine new cases, and the test against the database, fail without the change. The other two are shapes that no deletion violates.
- The independent review follows on the pull request.

## Remarks

- A dataset that such a write left behind shows in `POST /validation/dataset`.
