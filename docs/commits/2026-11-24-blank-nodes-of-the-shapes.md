# Only the RDF lists and paths of the shapes are blank nodes to the validator

## Summary

Issues [#115](https://github.com/SynArch-NL/HealthyData/issues/115) and [#75](https://github.com/SynArch-NL/HealthyData/issues/75). The validation worker made a blank node of every IRI that was the subject of an `rdf:first`, `rdf:rest` or path-operator triple anywhere in the dataset, in every position. A client with `triples:write` and without `shapes:write` could therefore store `rdf:type rdf:first "x"`, after which no `rdf:type` triple reached the engine as `rdf:type`: class-targeted shapes applied to nothing and every later write passed. The same rule made the term kind of an RDF list node in data depend on its own triples, so incremental and full validation could disagree (#75), and named such a node by a hash in reports.

The worker now treats as blank nodes exactly the nodes of the shapes' lists and paths, found from `sh:in`, `sh:and`, `sh:or`, `sh:xone`, `sh:languageIn`, `sh:ignoredProperties` and `sh:path`; every other IRI stays an IRI. Such a node used as a predicate makes the shapes graph invalid (400 `InvalidShapesGraph`), and incremental validation treats a write with it as a predicate as a shape change. ADR 0005 records the decision.

## Changes included

- `src/validation/shacl/core-worker-source.ts`: `shapeStructure` computes the structural nodes from the shape parameters and refuses one used as a predicate; the shape check's `path()` takes an IRI as a predicate path.
- `src/validation/shacl/core-read-patterns.ts`: `isShapeChange` also looks at the predicate; the read of `rdf:first` at the node a nested shape checks is gone, since a node's term kind no longer depends on its own triples.
- `tests/validation/core-validation.spec.ts`: list triples on `rdf:type` and `rdfs:subClassOf` outside the shapes leave the shapes in force; a data list node is named by its IRI; a node of the shapes' lists as a predicate, and a list planted on a predicate that a shape then names as its path, are refused.
- `tests/validation/incremental-equivalence.spec.ts`: RDF list nodes in data as values of a root and of a nested property shape (`sh:nodeKind sh:IRI` and `sh:BlankNode`, `sh:pattern`, `sh:in`) and as a focus node give the same errors in both modes. The two cases that encoded the old term kind now expect the new one.
- `tests/auth.e2e-spec.ts`: in full and in incremental validation, against PostgreSQL: a client without `shapes:write` writes a list triple on `rdf:type` or `rdfs:subClassOf` (with observations typed through a subclass in that case) and its invalid data is still refused, also by a write that validates in full, while the audit applies the shape; data with a node of the shapes' lists as predicate is refused; a warning on a data list node is reported by `POST /validation/subjects/:id/resolved`.
- `src/validation/shacl/core-worker-source.ts`, after the own review: the shape check refuses a literal in place of a list or path node; the structure walks the paths before the list parameters; reports, the focus filter and the subject filter name a node of the shapes' lists and paths by its IRI.
- `tests/validation/core-validation.spec.ts`, after the own review: the predicate refusal for a non-head node of each of the six list parameters and for a path node inside a sequence and an alternative; a complex path inside a sequence; a list named by a path and by `sh:in` in either order; literals in place of list and path nodes; cycles in a path and a list. `tests/validation/incremental-equivalence.spec.ts`: a node of a shape's list as a focus node, named by its IRI.
- `docs/architecture/adr-0005-blank-nodes-of-the-shapes-only.md` (new) and its row in `docs/architecture/README.md`; README ("SHACL Core validation", "Storing shapes") and `docs/architecture/incremental-validation.md`.

## Verification

- Without the change to `src/`, 12 of the new unit and equivalence tests and 5 of the new e2e tests fail; with it, all pass.
- `npm run typecheck` passes; the full suite passes against a disposable PostgreSQL 16.
- Own review (correctness, security, tests and documentation, then a reviewer who tried to refute each finding): ten findings stood, nine are fixed. A literal that spells the IRI of a list or path node passed the shape check (503 or an inert shape); a list named by both a path and a list parameter depended on the order of the triples; the focus filter and the reports compared the hash of a shape's node with IRIs, so incremental validation skipped such a focus node; the ADR claimed a planted list could not pass unseen and listed the wrong constraints as changed; several tests did not discriminate (the `rdfs:subClassOf` cases had no subclass triple, the incremental case refused on `main` too, the audit did not check `appliedShapeIds`) or were missing (members of sequence and alternative paths, the predicate refusal for every list parameter and node, the cycle guards); and `docs/api/api-layer.md` did not describe the rule. The planted-list case itself stays open as #163.

## Remarks

- What a validation accepts changes for RDF lists in data: their nodes are IRIs, so `sh:nodeKind sh:IRI` and `sh:IRIOrLiteral` accept and `sh:BlankNode` and `sh:BlankNodeOrLiteral` refuse them, and `sh:pattern`, `sh:minLength` and `sh:maxLength` apply to their IRI; `sh:in`, `sh:hasValue` and `sh:BlankNodeOrIRI` give the same verdict as before. The known consumers' shapes use neither `sh:BlankNode` nor `sh:BlankNodeOrLiteral`.
- A list written on a predicate before a shape names it still turns that shape's path into the planted sequence, and the shape write passes; until data uses the predicate, data that lacks it can pass. That gap stays for [#163](https://github.com/SynArch-NL/HealthyData/issues/163).
