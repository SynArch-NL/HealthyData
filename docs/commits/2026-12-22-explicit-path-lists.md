# The legacy explicit route refuses a path that carries stored list or path triples

## Summary

Issue [#206](https://github.com/SynArch-NL/HealthyData/issues/206). `POST /validation/subjects/:subjectValueListId` converts a JSON shape from the request to RDF and validates it over the stored dataset. The path of each property is the IRI of a predicate. When that IRI carries stored `rdf:first` or path-operator triples, the validator takes it as a node of a list or path of the shapes, as it does for every node of the shapes' structure (ADR 0005), and the shapes of this route are only the request's triples, which do not define that node. Before this change the route then answered `400` `InvalidShapesGraph` with `Invalid SHACL path`, or with `A node of an RDF list or path of the shapes is used as a predicate` when the predicate was in use, neither of which names the cause. Now the route refuses such a path before the validation, with `400` `InvalidShapesGraph` and a message that names the path and the triples it carries. The status and the code stay as they were.

## Changes included

- `src/validation/shacl/core-validation.service.ts`: `explicit` refuses a property whose `path` is the IRI subject of a stored `rdf:first` or path-operator triple, after the check of the target class and before the validation. A stored triple whose subject is a literal of the same spelling does not count, and neither does a list that holds the path as a member.
- `tests/validation/explicit-shapes.spec.ts`, a new `describe`: the refusal for a list, a list of two, a list on a predicate in use, `rdf:first` alone and a path operator, and for a path of the second property; a subject without the target class keeps its `TargetClassMismatch`; a path with `rdf:rest` alone, a path that a list holds as a member, and a literal subject of the path's spelling are judged as the predicate (`MinCountViolation`).
- `tests/validation-verdicts.e2e-spec.ts`: the steps of the issue through the route, which answers `400` `InvalidShapesGraph` and names the path.
- `docs/api/api-layer.md`, "Legacy JSON shape adapters"; ADR 0005, "Consequences".

## Verification

- Before the change, on `main`: the steps of the issue answered `400` `InvalidShapesGraph` with `Invalid SHACL path`, not `valid: true`; with the predicate in use elsewhere, the message was the one about a predicate. The refusal tests of `tests/validation/explicit-shapes.spec.ts` and the test in `tests/validation-verdicts.e2e-spec.ts` fail without the change in `explicit` and pass with it. Dropping the condition that the subject is an IRI makes the test of the literal subject fail; matching the path as an object too makes the test of the list member fail; checking the first property only, dropping `rdf:first` from the refused predicates, or refusing before the check of the target class each make one of the tests fail; refusing `rdf:rest` makes the test of `rdf:rest` alone fail.
- On Node 22 against a temporary PostgreSQL 16: `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` and `npm run check:mutations`.
- The independent review of the pull request (correctness and security; tests and documentation) found no finding above P3. After it, `rdf:rest` alone is no longer refused: it does not make the path a node of the structure, and on `main` such a path was judged as the predicate. Three tests were added for what no test pinned (a path of the second property, `rdf:first` alone, the order after the target class), and the texts say that the validator takes such a path as a node of a list or path of the shapes.

## Remarks

- The issue allowed a refusal or a verdict on the predicate. The refusal is the simpler choice: the route leaves the validator's structure of the shapes as it is, and refuses as a shape write that takes over stored list or path triples does (#163).
- `rdf:rest` alone on the path IRI does not make it a node of a list or path of the shapes, so the route judges such a path as the predicate, as before. The refused predicates follow the worker's structure of the shapes, which makes a node a list with `rdf:first` and a path with a path operator; the refusal tests hold the two together.
- The route refuses after the check of the target class: a subject without the target class still gets its `TargetClassMismatch` report, as before.
