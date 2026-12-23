# A list of the shapes ends only at the IRI rdf:nil

## Summary

Issue [#264](https://github.com/SynArch-NL/HealthyData/issues/264). The walk of an RDF list (`walkList` in `src/validation/shacl/rdf-list.ts`) ended a list at any term whose value is the IRI of `rdf:nil`, a literal of that spelling included. The engine does not take such a literal for `rdf:nil`, so a shape whose list ended in one passed the worker's shape check. For a list of `sh:in`, `sh:languageIn`, `sh:and`, `sh:or`, `sh:xone` or a path, the engine then failed on it: a validation with a focus node for the shape answered `503` `ValidationEngineFailure`, not retryable, instead of `400`.

Now the walk checks for a literal before it checks for `rdf:nil`. Such a list ends at a literal, as any list that ends in a literal does: the worker refuses it with `400` `InvalidShapesGraph`, `Malformed RDF list at the literal http://www.w3.org/1999/02/22-rdf-syntax-ns#nil`, and the read analysis of incremental validation gives up on it as a malformed RDF list. The same holds for such a literal in place of the whole list (`sh:in "http://www.w3.org/1999/02/22-rdf-syntax-ns#nil"`), which the walk read as an empty list.

## Changes included

- **`src/validation/shacl/rdf-list.ts`:** `walkList` ends at a literal before it compares the term with `rdf:nil`; its comment says that only the IRI ends a list. The worker's shape check, its structure of the shapes, the read analysis and `shapeNodes` all walk a list through it, so nothing under `src/validation/shacl/worker/` changes: the shape check already refuses a list that ends at a literal.
- **Tests:**
  - `tests/validation/shape-refusals.spec.ts`: three rows in "the refusals of RDF lists", through `CoreValidationService` and its worker process: an `sh:in` list whose `rdf:rest` is the literal, the literal in place of the list, and a sequence path whose list ends in the literal. Each expects `InvalidShapesGraph` with the message of a malformed list.
  - `tests/validation/rdf-list.spec.ts`: the test of the walk that held the old tolerance now expects the walk to end at the literal, with the defect of a literal, also for the literal as the head. A new `describe`, "a list that ends in a literal spelled like rdf:nil", covers each caller: the worker's shape check (`checkShapes`, the list as that of `sh:in` and of `sh:or`), the read analysis (`analyzeShapes`, the list as that of `sh:or`, a sequence path and an alternative path, and the literal in place of the list of `sh:or` and of an alternative path), and `shapeNodes`, which reaches the nodes up to the literal, as the worker's structure (`shapeStructure`) does.
- **`docs/api/api-layer.md`**, "Storing shapes": a list ends in the IRI `rdf:nil`, and one that ends in a literal, also one spelled like `rdf:nil`, is rejected with `InvalidShapesGraph`.

## Verification

- Before the change, the two rows of `tests/validation/shape-refusals.spec.ts` answered `503` `ValidationEngineFailure` with `SHACL validation engine failure`, on the base of this branch and on `efa4fd8`, the commit of the issue.
- Each new or changed test fails with the old order of the two checks in `walkList`, except the one of `shapeNodes` (see Remarks): the three refusal rows, the test of the walk, the shape check and the two tests of the read analysis.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16, after the review: 2,155 of 2,156 tests passed, 124 files. The one failure was a test of `tests/terms-outside-the-iri-rules.e2e-spec.ts` that ran past its 5-second timeout, as in the run before the review; this change does not touch it, and run again on its own, the file passed (2 tests).
- `npm run check:mutations`: 16 of 16 mutations rejected.
- The independent review of the pull request (correctness, edge cases and security; tests and documentation) found no finding above P3 and no way for a client without `shapes:write` to make writes fail where they passed before. After it, the read analysis is tested with the literal in place of the whole list (`sh:or`, `sh:alternativePath`), and the worker's refusal with a sequence path; and the Remarks name every kind of shape that was accepted before and is refused now.

## Remarks

- **The test of `shapeNodes` passes without the change.** `shapeNodes` and the worker's structure of the shapes take the nodes that the walk reaches, and the members of the list, but not where the list ends, and the walk reaches the same nodes before and after the change. Only `listDefect` reads the end, in the shape check and the read analysis. The test holds that `shapeNodes` and the worker's structure keep reaching the same nodes for such a list.
- **Only the IRI.** The walk now ends at `rdf:nil` only for a term that is not a literal. A blank node never has the value of `rdf:nil`: HD stores IRIs and literals only, and the worker names the blank nodes of the shapes by a hash of their IRI. So no further check of the term kind is needed for "only the IRI `rdf:nil`".
- **Shapes that were accepted before.** Before the change, the engine failed on such a list only when it read it. It did not for a shape without a focus node, for a shape with `sh:deactivated true`, or for `sh:ignoredProperties`, which the engine reads as empty when it is not a list, with or without `sh:closed true`; those validations passed. Now the shape check refuses the shapes graph in each of these cases, as it does any other malformed list and as it refused `sh:ignoredProperties "foo"` before: a dataset that already holds such a list answers `400` to every validated write until a write with `shapes:write` corrects it.
