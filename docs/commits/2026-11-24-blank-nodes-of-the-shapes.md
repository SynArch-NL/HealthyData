# Only the RDF lists and paths of the shapes are blank nodes to the validator

## Summary

Issues [#115](https://github.com/SynArch-NL/HealthyData/issues/115) and [#75](https://github.com/SynArch-NL/HealthyData/issues/75). The validation worker made a blank node of every IRI that was the subject of an `rdf:first`, `rdf:rest` or path-operator triple anywhere in the dataset, in every position. A client with `triples:write` and without `shapes:write` could therefore store `rdf:type rdf:first "x"`, after which no `rdf:type` triple reached the engine as `rdf:type`: class-targeted shapes applied to nothing and every later write passed. The same rule made the term kind of an RDF list node in data depend on its own triples, so incremental and full validation could disagree (#75), and named such a node by a hash in reports.

The worker now treats as blank nodes exactly the nodes of the shapes' lists and paths, found from `sh:in`, `sh:and`, `sh:or`, `sh:xone`, `sh:languageIn`, `sh:ignoredProperties` and `sh:path`; every other IRI stays an IRI. Such a node used as a predicate makes the shapes graph invalid (400 `InvalidShapesGraph`), and incremental validation treats a write with it as a predicate as a shape change. ADR 0005 records the decision.

## Changes included

- `src/validation/shacl/core-worker-source.ts`: `shapeStructure` computes the structural nodes from the shape parameters and refuses one used as a predicate; the shape check's `path()` takes an IRI as a predicate path.
- `src/validation/shacl/core-read-patterns.ts`: `isShapeChange` also looks at the predicate; the read of `rdf:first` at the node a nested shape checks is gone, since a node's term kind no longer depends on its own triples.
- `tests/validation/core-validation.spec.ts`: list triples on `rdf:type` and `rdfs:subClassOf` outside the shapes leave the shapes in force; a data list node is named by its IRI; a node of the shapes' lists as a predicate, and a list planted on a predicate that a shape then names as its path, are refused.
- `tests/validation/incremental-equivalence.spec.ts`: RDF list nodes in data as values of a root and of a nested property shape (`sh:nodeKind sh:IRI` and `sh:BlankNode`, `sh:pattern`, `sh:in`) and as a focus node give the same errors in both modes. The two cases that encoded the old term kind now expect the new one.
- `tests/auth.e2e-spec.ts`: in full and in incremental validation, against PostgreSQL: a client without `shapes:write` writes a list triple on `rdf:type` or `rdfs:subClassOf` and its invalid data is still refused; data with a node of the shapes' lists as predicate is refused; a warning on a data list node is reported by `POST /validation/subjects/:id/resolved`.
- `docs/architecture/adr-0005-blank-nodes-of-the-shapes-only.md` (new) and its row in `docs/architecture/README.md`; README ("SHACL Core validation", "Storing shapes") and `docs/architecture/incremental-validation.md`.

## Verification

- Without the change to `src/`, 12 of the new unit and equivalence tests and 5 of the new e2e tests fail; with it, all pass.
- `npm run typecheck` passes; the full suite passes against a disposable PostgreSQL 16 (54 files, 525 tests).

## Remarks

- What a validation accepts changes for RDF lists in data: their nodes are IRIs, so `sh:nodeKind sh:IRI` accepts and `sh:nodeKind sh:BlankNode` refuses them. The known consumers' shapes do not use `sh:nodeKind sh:BlankNode`.
- A list written on a predicate before a shape names it still turns that shape's path into a sequence until data uses the predicate; from then on the shapes graph is refused, naming the predicate (ADR 0005, "Consequences").
