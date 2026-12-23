# The worker validates a shape at each visit, and bounds the visits of a validation

## Summary

Issues [#102](https://github.com/SynArch-NL/HealthyData/issues/102) and [#76](https://github.com/SynArch-NL/HealthyData/issues/76), as the owner chose on 2026-12-23. shacl-engine 1.1.3 validated a shape once for each focus node and value paths in a run, and replayed its results where the run reached the shape there again. The replay left out the results of the shape's nested property shapes, and could take the results of a validation that had not ended, as the engine validates the members of `sh:and`, `sh:or` and `sh:xone` and the values of a qualified count side by side. So a validation missed violations that SHACL Core gives, or made violations under `sh:not` and `sh:xone` that it does not give, and full and incremental validation disagreed where root shapes or focus nodes shared a shape (#76).

The worker now validates a shape wherever a validation reaches it: it replaces the engine's `Shape.prototype.validate` (`validateEachVisit`), and the contexts get a store of results that keeps none, as nothing replays them. Without the replay a shape is validated once for each route to it, and the routes can double with each level of nesting. A new bound of the worker, `SHACL_MAX_SHAPE_VISITS` (default 1,000,000), counts the visits of shapes in a validation and ends one above it with `503` `ValidationWorkLimit` (`SHACL shape visit limit exceeded`), as `SHACL_MAX_PATH_EDGES` does for the edges of paths. [ADR 0013](../architecture/adr-0013-validate-each-visit-of-a-shape.md) records the decision, what was measured and the options not chosen.

What changes for a stored dataset: a full validation refuses datasets that it accepted, where a replay hid a violation, and accepts datasets that it refused, where a replay made a violation under `sh:not` or `sh:xone`. Incremental and full validation give the same errors for these forms, and AGENTS.md no longer lists #76 as a known difference. `sh:qualifiedValueShapesDisjoint true` stays refused, as the owner decided on 2026-12-22; ADR 0004 is amended to say so and why.

## Changes included

- `src/validation/shacl/worker/engine.ts`: `validateEachVisit`, which replaces `Shape.prototype.validate` (`lib/Shape.js`, declared in `untyped-modules.d.ts`) with the validation of the shape's constraints at each visit, and the types of what it reads (`VisitedShape`, `VisitContext`, `ResultStore`). It fails at load when the engine's method or the getter of the shape's validator is gone.
- `src/validation/shacl/worker/validate.ts`: installs it with a count of the visits; a validation over the request's bound ends with `ShapeVisitLimit`, which the worker answers as `ValidationWorkLimit` with the limit it went over. `src/validation/shacl/worker/protocol.ts`: the request's `maxShapeVisits`, and the `limit` of a `ValidationWorkLimit`.
- `src/validation/shacl/core-validation.service.ts`: sends the bound, and answers a `ValidationWorkLimit` with the message and the log line of the limit that the worker names.
- `src/config/env.schema.ts`, `.env.example` and the README: `SHACL_MAX_SHAPE_VISITS`, with how its default was chosen.
- Comments that described the replay as current: `worker/paths.ts`, `worker/shapes.ts` (the refusal of the disjoint count, which stays), and two tests.
- `tests/validation/incremental-equivalence.spec.ts`: the thirteen reproductions as tests, each through `CoreValidationService` in full validation, as a dry run and as written with incremental validation, and with the errors that SHACL Core gives: five forms that reproduce it on the engine alone (1a, 1b, 2, 3 and 5), forms 1 with two property shapes and 3 of #102, the three forms of #76, the case of the review of #308, and two controls. Each checks that its change validates a subgraph, not the whole store.
- `tests/validation/shape-visit-limit.spec.ts` (new): the default and the minimum of the setting; a validation with as many visits as the bound passes, and one with one more ends with the `503`, its message and a warning that names the setting, and the worker goes on; the visits of two root shapes and of an incremental validation count alike; the bound ends a validation inside the branches of `sh:and`, `sh:or` and `sh:xone`; nesting that doubles with each level ends at a bound of 20,000 within 3 seconds, and at the default; the default leaves a store of 249,996 triples under shapes as applications write them (twelve classes, 388,178 visits, 1.55 per triple) valid, which a bound of 300,000 does not; and the files of the engine that the replacement relies on, by their hashes.
- `tests/validation/repetition-paths.spec.ts`: two tests rewritten (Verification).
- `tests/validation/engine-fields.spec.ts`: the fields that the replacement reads, on the engine's own shapes, validators, contexts and stores. `tests/source-rules.spec.ts`: the validation process loads `shacl-engine/lib/Shape.js`. `tests/validation/path-edge-limit.spec.ts`: the requests carry the new bound.
- `docs/architecture/adr-0013-validate-each-visit-of-a-shape.md` (new) and its row in `docs/architecture/README.md`; ADR 0004 and ADR 0006 amended, with their rows; `docs/architecture/incremental-validation.md`, "Validation" and "Evidence"; `docs/api/api-layer.md`: the `503` in the table of errors, the bound under "Limits of a validation", and the refusal of the disjoint count; AGENTS.md: the rule of the two modes, and `ValidationWorkLimit`.

## Verification

- **The reproductions.** On `main` (`f0799db`), with this change's `incremental-equivalence.spec.ts`, ten of the thirteen tests fail; engine form 1b and the two controls, which `main` already answered as SHACL Core does, pass. The same ten fail on this change without `validateEachVisit`. With it, all thirteen pass.
- **The two rewritten tests of `repetition-paths.spec.ts`.** Both pinned the replay, and fail without `validateEachVisit`.
  - "are those of grapoi's evaluation" compared, over 3,000 random datasets, HD's reports with grapoi's and with a third evaluation without the engine's replays (a text of its own for each validation). Each result in which HD's report differed from grapoi's had to be one that the third evaluation, SHACL Core's, agreed with, and both a result more and a result fewer had to occur. With the replay gone the reports no longer differ, and grapoi's evaluation is that third evaluation: the test requires HD's verdict and results to be grapoi's, as multisets.
  - "reports a nested shape for each repetition path that reaches its value" required that grapoi's evaluation miss a violation that HD's gives. Both give it now.
- **The bound.** With the check of the bound taken out, six of the eight tests of `shape-visit-limit.spec.ts` fail: the boundary, the counts, the branches, both doubling tests, which then run 26 seconds and end by another limit, and the default, as a bound of 300,000 no longer ends the store. The test of the setting and that of the hashes do not depend on it.
- **The default.** Visits of a full validation, in the worker's function, of the stores of the measurement under three sets of shapes in use, at 250,000 triples: 287,746, 351,726 and 382,350, 1.15 to 1.53 per triple, and the same in their stores with violations; an incremental validation of a write of about 30 triples there: 50 to 63. At 50,000 triples: 49,288 to 71,144.
- **Table 1**, the stores of the three sets of shapes (A, B and C), `main` (`f0799db`) against this change with the default bound, each in its own process and one at a time, two runs. Full is a full validation; incremental, the validation of a write of about 30 triples after an audit has learned the shapes. Seconds of the validation and the worker's peak RSS; the stores with violations (88 to 461 errors) behave the same:

  | shapes, triples | mode | `main` s | this change s | `main` MB | this change MB |
  | --- | --- | ---: | ---: | ---: | ---: |
  | A, 50,000 | full | 1.54 / 1.55 | 1.44 / 1.47 | 311 / 297 | 290 / 275 |
  | A, 50,000 | incremental | 0.103 / 0.108 | 0.103 / 0.116 | 133 / 134 | 133 / 134 |
  | B, 50,000 | full | 1.38 / 1.38 | 1.31 / 1.30 | 287 / 287 | 273 / 275 |
  | B, 50,000 | incremental | 0.105 / 0.105 | 0.103 / 0.104 | 133 / 133 | 133 / 133 |
  | C, 50,000 | full | 1.75 / 1.72 | 1.66 / 1.69 | 302 / 301 | 280 / 280 |
  | C, 50,000 | incremental | 0.125 / 0.124 | 0.124 / 0.125 | 138 / 137 | 138 / 137 |
  | A, 250,000 | full | 6.51 / 6.72 | 6.11 / 6.02 | 787 / 807 | 771 / 771 |
  | A, 250,000 | incremental | 0.295 / 0.329 | 0.292 / 0.302 | 133 / 134 | 133 / 134 |
  | B, 250,000 | full | 7.30 / 7.46 | 6.98 / 7.02 | 869 / 839 | 840 / 842 |
  | B, 250,000 | incremental | 0.336 / 0.337 | 0.337 / 0.333 | 134 / 133 | 133 / 133 |
  | C, 250,000 | full | 8.06 / 7.91 | 7.46 / 7.28 | 821 / 783 | 726 / 763 |
  | C, 250,000 | incremental | 0.356 / 0.342 | 0.349 / 0.345 | 140 / 139 | 139 / 140 |

  In every row the reports of `main` and this change are the same: their hashes are equal. No incremental validation fell back to a full one.
- **Table 2**, structures with many routes to one shape, in the worker's function with its heap of 1,024 MiB and its stack (`main` from the measurement before this change, this change at the default bound):

  | structure | `main` | this change |
  | --- | --- | --- |
  | 1,000 root shapes sharing a nested shape, 1,000 focus nodes | 10.2 s, invalid | `ValidationWorkLimit`, 7.2 s, 774 MB |
  | the same, 2,000 root shapes | 20.3 s, invalid | `ValidationWorkLimit`, 10.4 s |
  | the same, conforming, 1,000 root shapes | 9.6 s, valid | `ValidationWorkLimit`, 8.5 s, 207 MB |
  | the same, a property shape each, 2,000 root shapes | stack overflow, 19 s | `ValidationWorkLimit`, 10.8 s |
  | `sh:node` and a qualified value shape of the next level, 20 or 30 levels, conforming | 0.02 s, valid | `ValidationWorkLimit`, 8.2 s, 185 MB |
  | two property shapes on one path, each nesting the next pair, 20 or 30 levels, conforming | 0.02 s, valid | `ValidationWorkLimit`, 12.8 s, 188 MB |
  | the same two structures, failing at the last level | 0.02 s, invalid | out of heap after 16 to 18 s |
  | the pairs failing at the last level, 17 levels | 0.02 s, invalid | stack overflow after 7 s (`ValidationEngineFailure`) |
  | `sh:and` of one shape twice at each level, 18 to 30 levels | 0.02 s | out of heap after 7 s |
  | 200 to 4,000 root shapes, each entering a chain of as many nested property shapes at its own level, a warning at each level, 50 focus nodes | 0.8 to 12.6 s, valid; a stack overflow at 4,000 | out of heap after 22 to 26 s |
  | 1 to 200 root shapes with a qualified count of a shape that fails with 500 to 2,000 results at a value that as many focus nodes share | 0.1 to 9.6 s, invalid | out of heap after 9 to 11 s |
  | 100 or 2,000 root shapes with two property shapes on one path that nest one shape with a warning, 10 focus nodes of 1,000 values | 0.5 to 1 s, valid | out of heap after 18 s |

  With the replay off and no bound, the structures that now end at the bound ran out of heap after 18 to 24 seconds, took 19 seconds, or ended at the path edge bound after 25 to 37 seconds.
- The mutation check (`npm run check:mutations`) breaks no line of the replay or of a result cache, so it is unchanged.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass. `npm test` against a disposable PostgreSQL 16: 2,320 tests in 128 files pass. `npm run check:mutations`: 16 of 16 mutations are rejected.
- **The independent review:** two reviewers (correctness, edge cases and security; tests and documentation), then a check that tried to refute each finding. No security finding.
  - **One P2.** The cost of nested shapes over a shared node, which the documents left out (Remarks). By the owner's choice they now describe it, a test pins its count of visits, and #312 holds the cost.
  - **Four P3s, fixed:**
    - the test of the branches ended at a root shape: its bound is now 1,001, so visit 1,002 is a member of the logical shape;
    - ADR 0004's amendment gave the owner a reason the owner did not give, and its index row read as if #102 needed the design;
    - the lower end of the times at which the heap ran out is 7 seconds, not 6;
    - the warning of either limit is now tested with its setting and value.
  - **Refuted:**
    - a request without `maxShapeVisits`, which the protocol's type requires;
    - AGENTS.md on `repetition-paths.spec.ts`: grapoi's mode is now the one without the replay.
  - **Seen and left:** `context.results = noResults` has no test of its own; its effect is memory only. That every visit after the bound fails, also in branches that the engine started beside it, is pinned by no test: only the time shows it.

## Remarks

- **What costs more now.** Shapes that reach one shape along many routes at the same focus node: nesting in which each level reaches the next twice, and many root shapes that share a nested shape over the same focus nodes. The bound ends them where their visits keep no results. Where every visit keeps a result, where `sh:and` validates one shape twice at each level, or where a nested shape with many results is reached from many focus nodes, the worker can run out of its heap below the bound, after 7 to 26 seconds in the measurement: HD answers `503` `ValidationResourceLimit`, starts a new worker for the next validation (ADR 0012) and goes on itself. The bound counts visits, as the owner chose, so it does not end those first.
- **Left for later, possibly as issues:** refusing shapes with too many routes when they are written; merging identical results in the report; revisiting ADR 0004; and a bound on the results or the validations in flight beside the visits, which would end the shapes above before the worker's heap does.
- **Nested shapes over a shared node cost more** ([#312](https://github.com/SynArch-NL/HealthyData/issues/312)). The nested shapes of a node that many focus nodes reach through a nested shape are validated once for each of them: with two levels of `sh:node`, m persons that share an employer with k departments take m·(4+2k) visits (`tests/validation/shape-visit-limit.spec.ts`). This change is about 2.8 times slower there than `main`, which validated the departments once and could miss their violations for all but one person. At the default bound such a store ends from m·k ≈ 500,000 (2,000 persons and 250 departments, 4,514 triples); `main` ended it on the path edge bound from about 2,000,000. An incremental write to the shared node meets the same bound. None of the measured shape sets uses `sh:node`. The owner chose to describe this and to leave the cost to #312.
- The default is a fixed number, as `SHACL_MAX_PATH_EDGES` is: the visits depend on the shapes and on how the data shares nodes, not on its size alone. A larger `SHACL_MAX_DATA_TRIPLES` can need a larger value.
- The engine still makes the text of a context for each result (HD's `contextId`, ADR 0006), which nothing reads any more; the replacement of `Context.prototype.id` stays for its bound on that text.
