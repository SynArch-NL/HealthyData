# A shape that a validation reaches again gives all of its results

## Summary

Issues [#102](https://github.com/SynArch-NL/HealthyData/issues/102) and [#76](https://github.com/SynArch-NL/HealthyData/issues/76), in one change, as the owner decided on 2026-12-20: the fix is in HD's validation worker, not in a patch or a fork of shacl-engine, and its cost is measured.

shacl-engine validates a shape once for each focus node and paths of the value in a run of its validator, and when the run reaches the shape again it replays the results stored under the shape's own id. The results of a nested property shape are stored under that property shape, so a shape that failed only through one conformed the second time. The engine also replays a validation that has not ended, with the results it has so far: it validates the shapes of `sh:and`, `sh:or`, `sh:xone` and the qualified value shapes side by side. So a violation could be missed under `sh:node`, `sh:xone` and the qualified counts, or made under `sh:not`. A full validation is one run for all shapes, an incremental one a run for each shape, so the modes could disagree (#76). ADR 0004 refused `sh:qualifiedValueShapesDisjoint true` because the same replay made a disjoint count leave out a value it should count.

The worker now replaces the engine's validation of a shape (`Shape.prototype.validate`). It still validates a shape once in a run at a focus node with the paths of the value, so a shape that the shapes reach along many routes costs no more than before, but into a report of its own, and every validation that reaches it again, also while it runs, gets all of its results. With the count of disjoint qualified values now that of SHACL Core, the worker accepts `sh:qualifiedValueShapesDisjoint true` again, and ADR 0004 is superseded. A validation that reaches a shape it is itself validating would wait for itself; HD refuses recursive shapes, and now also a recursion through the sibling shapes of a disjoint qualified value shape.

What changes for a dataset:

- **A full validation can refuse a dataset that it accepted before.** Where a run reached a shape again that failed only through a nested property shape, it now gives SHACL's violation: a named shape reached twice from one shape (as by `sh:or` and `sh:node`), or by two property shapes on one path; a shape that two members of `sh:or`, `sh:and` or `sh:xone` reach side by side; one named qualified value shape on two sibling property shapes; a disjoint count; two root shapes that share a nested shape; focus nodes of one shape that share a qualified value. A dataset that conformed before can so be invalid now: every later write answers `400` until the shapes or the data change, and `POST /validation/dataset` finds it.
- **A full validation can accept a dataset that it refused before,** where the replay made a shape under `sh:not` conform.
- **An incremental validation gives the same errors as the full one** for these forms. Before, it found the violations of the forms across root shapes, which the full one missed, and missed those within one shape as the full one did.
- **Shapes with `sh:qualifiedValueShapesDisjoint true` are accepted.** A shape set in which a sibling of a disjoint qualified value shape leads back to it is refused as recursive. No stored shapes become refused: such a recursion needs the construct, which was refused until now.

## Changes included

- `src/validation/shacl/worker/validate.ts`: `validateShape`, installed as the engine's `Shape.prototype.validate`. It keeps a promise of the results of each validation of a run, by the engine's own id of the validation and the run's `processed`, validates into a child context of its own, and pushes all of the results to each context that reaches the shape.
- `src/validation/shacl/worker/engine.ts`: `replaceShapeValidation`, which fails at load when the engine's `Shape` has no `validate` method; the types of what the worker reads of the engine's shape (`shapeValidator`), context (`report`, `processed`, `create`, `id`) and report. `untyped-modules.d.ts` declares `shacl-engine/lib/Shape.js`.
- `src/validation/shacl/worker/shapes.ts`: `checkShapes` no longer refuses `sh:qualifiedValueShapesDisjoint true`, and counts the sibling shapes of such a shape as shapes it refers to, so a recursion through them is refused.
- `src/validation/shacl/shacl-constructs.ts` and `core-read-patterns.ts`: the construct is no longer refused, so `GET /validation/capabilities` no longer lists it; the read analysis applies the sibling shapes of a disjoint qualified value shape to the values of its path, as the engine does, and no longer switches incremental validation off for it.
- `src/validation/shacl/worker/paths.ts`: the comment on the paths of a value no longer says that a shared validation is replayed in part.
- Tests:
  - `tests/validation/shape-replays.spec.ts` (new): 1,500 random datasets over shapes that reach two nested shapes from two root shapes, two property shapes on one path, `sh:and`, `sh:or`, `sh:xone`, `sh:not`, qualified value shapes and disjoint siblings, validated in one run for all shapes and in a run for each shape, compare their reports with those of a run that validates every shape again, which is SHACL Core's; and a hash check of the engine's files that the replacement and the refusal of recursion rely on.
  - `tests/validation/incremental-equivalence.spec.ts`: nine targeted forms of #102 and #76, each with the violations that SHACL gives, in full, written and planned validation; the sample of `sh:qualifiedValueShapesDisjoint` is now `true`, with a change of what the sibling reads; a test that the analysis reads the siblings' reads with `true` and not with `false`.
  - `tests/validation/core-validation.spec.ts`: the disjoint count of #102 gives the violation that SHACL gives, for `true`, `"1"^^xsd:boolean` and `false`, and none when the value conforms to a sibling with `true`.
  - `tests/validation/shape-refusals.spec.ts`: a disjoint qualified value shape whose sibling leads back to it is refused as recursive, for `true` and `"1"^^xsd:boolean`; the refusal of the construct is gone.
  - `tests/validation/shacl-core-deviations.spec.ts`: `true` stays incremental, and the capabilities no longer list it.
  - `tests/validation/repetition-paths.spec.ts`: the reports of HD's step and of grapoi's are now those of SHACL Core on every seed, where they could miss results before; the hand case gives both results for both steps.
  - `tests/validation/engine-fields.spec.ts` checks the new engine fields on the engine's own objects, and that a child context has a report of its own, the run's `processed` and the same id; `tests/source-rules.spec.ts` lists the engine module that the worker now loads.
- Documents: [ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md) (the replaced validation, its consequences, the options not chosen and a new run of the W3C core tests; status and its row in the index), [ADR 0004](../architecture/adr-0004-refuse-disjoint-qualified-value-shapes.md) (superseded, with its row in the index), `docs/api/api-layer.md` (the refused constructs), `docs/architecture/incremental-validation.md` (the sibling reads) and `AGENTS.md` (#76 is no longer a known difference of the modes).

## Verification

- **The forms fail without the change.** On copies, restored afterwards:
  - without the replaced validation, the nine targeted forms, the disjoint count of `core-validation.spec.ts`, both tests of `repetition-paths.spec.ts` and the random comparison of `shape-replays.spec.ts` fail;
  - with a validation that gives the results only once it has ended, and nothing to a validation that reaches it while it runs, the forms under `sh:or` and `sh:xone` side by side and the random comparison fail;
  - without the siblings as references of a disjoint shape, both refusals of a recursion through them fail; such shapes then make the validation wait for itself, with no answer until the worker's time limit;
  - without the sibling reads in the analysis, the test of the reads with `true` and the sample of the construct in the equivalence test fail.
- **Cost.** In the worker's validation function in one process, three runs each, before and after the change, and for comparison with every validation of a shape made again (as the engine without its cache):

  | Case | Before | After | Without the cache |
  | --- | ---: | ---: | ---: |
  | The store behind the README's heap figures, 249,996 triples | 5.06 to 5.08 s | 4.68 to 4.76 s | 4.53 to 5.02 s |
  | One named shape that ten property shapes of two root shapes reach at each of three values, 10,000 focus nodes, 100,069 triples | 6.96 to 7.34 s | 6.71 to 6.94 s | 13.4 to 14.8 s |
  | Shapes that reach one shape along 4,096 routes (`sh:and` twelve levels deep), 100 focus nodes | 0.06 s | 0.07 to 0.08 s | 7.1 to 8.5 s, up to 1.9 GB of heap |
  | The same along 65,536 routes | 0.07 s | 0.08 to 0.09 s | |

  The heap in use after the validation was 549 to 742 MB before and 583 to 586 MB after for the store, 462 to 480 MB before and 521 to 552 MB after for the shared shape. A recursive shape is refused before and after the change, so no validation runs it.
- **W3C SHACL Core tests**, as ADR 0006 ran them, with the copy of the core tests in the package of shacl-engine 1.1.3: 91 of 98 passed before the change and 93 after. `property/qualifiedMinCountDisjoint-001` and `property/qualifiedValueShapesDisjoint-001` pass now; `node/qualified-001` is refused for qualified counts on a node shape.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` passes 2,068 tests in 120 files, and `npm run check:mutations` rejects 16 of 16 mutations.
- The independent review follows on the pull request.

## Remarks

- **The `details` of a result** now hold the results of a nested shape on every route by which the shapes reach it, as a run without the cache gives them. For shapes that reach one shape along thousands of routes, the first violation's details then fill the report's limit, and the report is cut (`truncated`): in the measured case of 4,096 routes the report holds one of the 50 violations. The verdict is the same.
- **`node/qualified-001`** of the W3C tests was refused for `sh:qualifiedValueShapesDisjoint true`; it is now refused because HD accepts `sh:qualifiedMinCount` and `sh:qualifiedMaxCount` only on a property shape, where SHACL Core ignores them on a node shape. That refusal is older than this change, and no such shape is known.
- **Upstream.** A report of the defect, with a reproduction against shacl-engine 1.1.3 alone, is prepared for the engine's maintainers. The replaced validation ends when the engine replays all results of a shape (ADR 0006).
