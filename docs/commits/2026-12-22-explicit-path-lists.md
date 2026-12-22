# The legacy explicit route refuses a path that carries stored list or path triples

## Summary

Issue [#206](https://github.com/SynArch-NL/HealthyData/issues/206). `POST /validation/subjects/:subjectValueListId` converts a JSON shape from the request to RDF and validates it over the stored dataset. The path of each property is the IRI of a predicate. When that IRI carries stored `rdf:first` or path-operator triples, the validator reads it as the list or path that those triples make, as it does for a node of the shapes' structure (ADR 0005). Before this change the route then answered `400` `InvalidShapesGraph` with `Invalid SHACL path`, or with `A node of an RDF list or path of the shapes is used as a predicate` when the predicate was in use, neither of which names the cause. Now the route refuses such a path before the validation, with `400` `InvalidShapesGraph` and a message that names the path and the triples it carries. The status and the code stay as they were.

## Changes included

- `src/validation/shacl/core-validation.service.ts`: `explicit` refuses a property whose `path` is the IRI subject of a stored `rdf:first`, `rdf:rest` or path-operator triple, after the check of the target class and before the validation. A stored triple whose subject is a literal of the same spelling does not count, and neither does a list that holds the path as a member.
- `tests/validation/explicit-shapes.spec.ts`, a new `describe`: the refusal for a list, a list of two, a list on a predicate in use, a path operator and `rdf:rest` alone; a path that a list holds as a member, and a literal subject of the path's spelling, are judged as the predicate (`MinCountViolation`).
- `tests/validation-verdicts.e2e-spec.ts`: the steps of the issue through the route, which answers `400` `InvalidShapesGraph` and names the path.
- `docs/api/api-layer.md`, "Legacy JSON shape adapters"; ADR 0005, "Consequences".

## Verification

- Before the change, on `main`: the steps of the issue answered `400` `InvalidShapesGraph` with `Invalid SHACL path`, not `valid: true`; with the predicate in use elsewhere, the message was the one about a predicate. The five refusal tests of `tests/validation/explicit-shapes.spec.ts` and the test in `tests/validation-verdicts.e2e-spec.ts` fail without the change in `explicit` and pass with it. Dropping the condition that the subject is an IRI makes the test of the literal subject fail; matching the path as an object too makes the test of the list member fail.
- On Node 22 against a temporary PostgreSQL 16: `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` and `npm run check:mutations`.
- The independent review follows on the pull request.

## Remarks

- The issue allowed a refusal or a verdict on the predicate. The refusal is the simpler choice: the route leaves the validator's structure of the shapes as it is, and refuses as a shape write that takes over stored list or path triples does (#163).
- `rdf:rest` alone on the path IRI does not make it a list to the validator, but it is refused with the others, so that the route refuses the same triples as the check of a shape write.
- The route refuses after the check of the target class: a subject without the target class still gets its `TargetClassMismatch` report, as before.
