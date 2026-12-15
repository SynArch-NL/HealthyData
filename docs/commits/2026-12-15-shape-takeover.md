# A shape write does not take over list or path triples that another client stored

## Summary

Issue [#163](https://github.com/SynArch-NL/HealthyData/issues/163). Since ADR 0005 the validator treats as blank nodes only the nodes of the shapes' RDF lists and paths. A client with `triples:write` and without `shapes:write` could still store `rdf:first`/`rdf:rest` triples on a predicate before any shape named it. A shape that later named the predicate as its `sh:path` then took the planted sequence as its path, so data that lacked the predicate passed `sh:minCount 1`. Now a write that makes a node part of the shapes' lists or paths is refused with `400` `InvalidShapesGraph`, naming the node, when that node carries stored `rdf:first`, `rdf:rest` or path-operator triples that the write does not send itself.

## Changes included

- `src/validation/shacl/core-worker-source.ts`: `refuseTakeover` computes the structure of the shapes before the write (the triples without the inserted ones, with the deleted ones) and refuses a node that becomes part of it while it carries list or path triples that the write did not send. Triples are compared by content, so a write that sends stored triples again counts as sending them, and a deleted and reinserted shape triple is not a takeover. `shapeStructure` can skip its predicate check, for the state before the write.
- `src/validation/shacl/core-validation.service.ts`: every validation of a write passes its change to the worker: `assertWritten` in both modes (a full validation now reads the inserted triples, one read by id next to the read of the whole store), `validatePlanned` and the fallbacks of incremental validation to a full one. Only the triples with a structure predicate are sent. An audit and the legacy routes have no change and no check.
- `tests/auth.e2e-spec.ts`, "The structure of the shapes", in both validation modes: the steps of the issue are refused at the shape write and leave nothing stored; the dry run of a transaction is refused; a planted node deeper in a sequence that the write builds is refused; a shape written in one batch, sent again, and with its path replaced in a transaction, and a shape write that sends a stored list again, are accepted.
- `README.md`, "Storing shapes", and ADR 0005, "Consequences".

## Verification

- With `refuseTakeover` switched off, the six refusal tests fail (three per mode); with it they pass.
- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite, `tests/validation/incremental-equivalence.spec.ts` included.

## Remarks

- A shape can no longer be built over two writes with its lists first: the second write takes over the first's list triples. Sending the list triples again with the shape is enough.
- The issue allowed a warning instead of a refusal. A refusal keeps the shapes from ever checking a planted path; a warning would have let the write pass.
