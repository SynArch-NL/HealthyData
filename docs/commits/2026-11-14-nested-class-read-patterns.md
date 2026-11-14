# Incremental validation: a nested `sh:class` reads only `rdf:type`

## Summary

Issue [#72](https://github.com/SynArch-NL/HealthyData/issues/72), a request from OneDB-Scheduler. The read analysis of incremental validation (`SHACL_INCREMENTAL_VALIDATION=true`) treated every nested shape on a value node as a read of all of that node's triples. With a common constraint such as `sh:path prov:wasAttributedTo; sh:or ( [ sh:class foaf:Person ] [ sh:class acc:User ] )`, every change to a user therefore revalidated every resource that points at that user, and the cost of editing a node grew with the number of nodes that refer to it. The architecture document already promised that referrers through `sh:class` are affected only when the `rdf:type` changes.

A nested shape now reads only what its own constraints read at the node it applies to: `sh:class` the `rdf:type`, nested property shapes their paths, and all of the node's triples only for `sh:closed` and the pair constraints, which already added that read explicitly. Targets do not apply to a nested shape, so they need no read there. A change of `rdf:type` still affects the referrers.

## Changes included

- `src/validation/shacl/core-read-patterns.ts`: `collect` no longer adds a read of all triples for the node that a nested shape applies to; the comments state which constraints read that node's triples.
- `tests/validation/incremental-equivalence.spec.ts`:
  - eight more shape templates (now twenty-six) on value nodes: nested `sh:closed` and pair constraints, also mixed with `sh:class` and under an inverse path, a nested property shape in `sh:qualifiedValueShape`, `sh:or` of a datatype and a class, and a nested shape with targets of its own;
  - a test per construct (`sh:or`, `sh:and`, `sh:xone`, `sh:not`, `sh:node`, `sh:qualifiedValueShape`): a label change of a node that a nested `sh:class` checks affects only that node, a type change also its referrers;
  - a test that a nested `sh:closed` and a nested pair constraint still read all triples of the node.
- `docs/architecture/incremental-validation.md`: the reads of nested shapes, and the evidence. The count of templates there was already one behind (seventeen against eighteen).

## Verification

- `npm run typecheck`, `npm run build` and `npm test` against a temporary PostgreSQL 16.
- **The tests catch the bug and the gap the old read hid:**
  - against the old analysis, the six new tests per construct fail;
  - with the fix but without the explicit read for a nested `sh:closed` and nested pair constraints, the equivalence test with the old eighteen templates still passed: the removed read had hidden that those reads were not tested. With the new templates, both the equivalence test and the new test fail;
  - without the `rdf:type` read of `sh:class`, the equivalence test and the `sh:class` tests fail.
- **shacl-engine 1.1.2** was checked for what nested shapes read: `sh:node`, `sh:property`, the logical constraints and `sh:qualifiedValueShape` validate the nested shape with the value node as focus node (below a value node, `sh:qualifiedValueShape` also applies the nested shape to the value node of the enclosing context, which the review found; see `2026-11-14-nested-class-read-patterns-review-fixes.md`); `sh:class` reads only that node's `rdf:type`, with subclasses from the shapes graph; `sh:closed` applies to node shapes only and reads the focus node's triples; the pair constraints read the predicate at the focus node of their shape. The worker refuses everything outside SHACL Core, so no other constraint can read a node's triples.
- **Effect on the shapes of the consumers.** With the shapes of OneDB-Scheduler, six read patterns of all triples disappear: through `prov:wasAttributedTo`, `org:organization`, `one:obligationSubject` and `one:preferenceSubject` (IRIs), and `sdo:startDate` and `sdo:endDate` (literals, where the pattern only cost a query per write). The read patterns of the WebArchi shapes do not change.
- **Measured in memory** (no database reads), with the shapes of OneDB-Scheduler and a synthetic dataset in which 10,000 resources are attributed to one user: renaming the user validated 10,001 focus nodes over a subgraph of 40,011 triples (1.2 s) before, and 1 focus node over 7 triples (32 ms) after. With 2,000 resources: 2,001 nodes and 276 ms before, 1 node and 16 ms after.

## Remarks

- Only incremental validation changes; a full validation reads everything as before. Routes, error codes and the state hash of a transaction are unchanged.
- A write that changes such a node no longer reports the warnings, and no longer lists the `appliedShapeIds`, of the nodes that refer to it, because their verdict cannot change. This follows the documented rule that a write is judged only on what it can affect.
- A transaction that deletes a triple and inserts the same triple again still counts it as changed. When a client rewrites a whole node including its unchanged `rdf:type`, the referrers are therefore still revalidated.
