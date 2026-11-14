# Nested `sh:class` read patterns: review fixes

## Summary

The own review of #73 (issue #72) found two places where the removed read of all triples of a nested node had covered a read that the analysis did not model, and gaps in the tests and the documentation. This commit fixes them.

- **A qualified value shape below a value node.** shacl-engine 1.1.2 validates a `sh:qualifiedValueShape` with the qualified value as focus node but keeps the value node of the enclosing context, and runs the qualified shape's own constraints and nested shapes on that node. Below a value node, a change to that node (for example the deletion of its `rdf:type` checked by `sh:qualifiedValueShape [ sh:class ex:B ]`) no longer reached the focus node, so the incremental validation accepted writes that a full validation rejects. The analysis now also collects a qualified value shape at the node of the property shape that holds it. This also covers deeper cases that were wrong on `main` already (a class checked past a path inside the qualified shape).
- **RDF list nodes in data below a nested shape.** The worker gives an IRI that is the subject of `rdf:first` or `rdf:rest` the term kind of a blank node, which it sees only when the node's triples are in the subgraph. A nested shape with only term constraints (`sh:node [ sh:nodeKind sh:IRI ]`) no longer loaded them, so the modes disagreed in both directions. A nested shape now reads `rdf:first` at its node. A change to `rdf:first` is a shape change, so this read never anchors an affected focus node; it only puts the node's triples in the subgraph, as on `main`.

## Changes included

- `src/validation/shacl/core-read-patterns.ts`: the `rdf:first` read of a nested shape and the second collection of a qualified value shape, with comments.
- `tests/validation/incremental-equivalence.spec.ts`:
  - four more templates (now thirty): `sh:and` with `sh:lessThanOrEquals`, a nested `sh:lessThan`, and two qualified value shapes below a value node;
  - 6,000 random cases instead of 3,000, with thresholds raised accordingly;
  - the test of nested `sh:closed` and pair constraints runs per constraint (`sh:closed`, `sh:equals`, `sh:disjoint`, `sh:lessThan`, `sh:lessThanOrEquals`);
  - eight cases that compare a full and an incremental validation for a qualified value shape below a value node, and two for a nested `sh:nodeKind` on an RDF list node in data;
  - the comment above the templates of the first commit describes them correctly.
- `docs/architecture/incremental-validation.md`: the two reads above, the evidence, and `warnings` under "What changes for consumers".
- `docs/commits/2026-11-14-nested-class-read-patterns.md`: corrections (eighteen templates on `main`, the description of the templates, the engine's qualified value shapes).

## Verification

- `npm run typecheck`, `npm run build` and `npm test` against a temporary PostgreSQL 16.
- **Own review:** three reviewers (correctness and edge cases, security and data integrity, tests and documentation) worked from the diff; a separate reviewer then tried to refute every finding and confirmed all of them, with adjusted severities. The review is on the pull request. Fixed here: the qualified value shape (P2), the RDF list nodes below nested shapes (P3), the weak guard of nested pair constraints (P2), and the documentation findings (P3).
- **Every read is now caught by a test when it is left out.** Mutants that drop the second collection of a qualified value shape, the `rdf:first` read, `sh:closed`, any single pair constraint, `sh:and`, `sh:xone` or the `rdf:type` read of `sh:class` each fail at least one test. The random test alone does not catch all of them, even at 20,000 cases: random data rarely builds the structure that a qualified value shape below a value node needs. That is why the direct tests exist.
- **No extra cost for consumers.** With the shapes of OneDB-Scheduler, the subgraph of a write takes the same 45 reader queries as on `main` (39 before this commit), and renaming a user still affects only that user. A read of `rdf:first` at every value node, which would also fix the older case below, took 118.

## Remarks

- Found in the review but already on `main`, each now an issue: a `sh:targetNode` whose triples are all deleted ([#74](https://github.com/SynArch-NL/HealthyData/issues/74)); RDF list nodes in data as value nodes of a shape that is not nested ([#75](https://github.com/SynArch-NL/HealthyData/issues/75)); shacl-engine's result cache, shared across root shapes in a full validation only ([#76](https://github.com/SynArch-NL/HealthyData/issues/76)).
- Stays: a nested shape with `sh:targetObjectsOf` still adds an inverse read at its node. It only reads more than needed, and the same shape is also collected as a root, where the read is needed.
- No consumer's shapes use `sh:qualifiedValueShape`.
