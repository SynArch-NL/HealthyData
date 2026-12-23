# A bound on the results that one validation builds

## Summary

Issue [#302](https://github.com/SynArch-NL/HealthyData/issues/302), with the second of its two remedies, as the owner chose on 2026-12-23. shacl-engine builds every result of a validation before the report keeps `SHACL_MAX_REPORT_RESULTS` of them, and the worker holds them all until then. A validation of about a million results, such as many shapes that each fail at many values, ran out of the worker's default heap of 1,024 MiB and answered `503` `ValidationResourceLimit`, which names no shape and comes again for every write to that store.

The worker now counts each result that the engine makes, nested results included, and a new bound, `SHACL_MAX_RESULTS` (default 400,000), ends a validation above it with `503` `ValidationWorkLimit` (`SHACL result limit exceeded`), as `SHACL_MAX_PATH_EDGES` and `SHACL_MAX_SHAPE_VISITS` do. HD logs a warning that names the setting and its value, and the worker goes on with the next validation. The count is a small wrapper around the engine's `Context.prototype.result`, the one place where the engine makes a result, which calls the engine's own method: the engine's logic and the reports stay as they were. [ADR 0013](../architecture/adr-0013-validate-each-visit-of-a-shape.md), which holds the worker's bounds, is amended.

The two spreads into `push` that collect the results of the engine in the worker are now loops, as #300 left to this issue: a spread passes each result as an argument, and the worker's stack refuses a call with between 400,000 and 500,000 arguments.

## Changes included

- `src/validation/shacl/worker/engine.ts`: `countEachResult`, which wraps `Context.prototype.result` with a count and calls the engine's own method. It fails at load when the method is gone.
- `src/validation/shacl/worker/validate.ts`: installs it with a count of the results; a validation over the request's bound ends with `ResultLimit`, which the worker answers as `ValidationWorkLimit` with the limit `results`. The results of the engine are added to the report's list one at a time instead of by a spread, in full and in incremental validation. `src/validation/shacl/worker/protocol.ts`: the request's `maxBuiltResults`, the limit `results`, and a comment that names the report's `maxResults` as `SHACL_MAX_REPORT_RESULTS`.
- `src/validation/shacl/core-validation.service.ts`: sends the bound, and answers its `ValidationWorkLimit` with the message `SHACL result limit exceeded` and the warning `SHACL validation exceeded its result limit of <value> (SHACL_MAX_RESULTS); the worker ended it`.
- `src/config/env.schema.ts`, `.env.example` and the README: `SHACL_MAX_RESULTS`, with how its default was chosen.
- `tests/validation/result-limit.spec.ts` (new):
  - the default and the minimum of the setting;
  - a validation with as many results as the bound passes, and one with one more ends with the `503`, its message and the warning, and the same worker validates the next;
  - results nested in another's details count, in full and in incremental validation;
  - the bound ends a validation inside the branches of `sh:and`, `sh:or` and `sh:xone`, the worker goes on, and the next validation has the whole bound;
  - 500,000 results of one shape, exactly at a raised bound, give a cut report in full and in incremental validation;
  - the default leaves a store of 249,997 triples in which every resource violates five constraints (218,351 results) answering with its report, which a bound of 200,000 does not;
  - a validation of a million results ends at the default, and the service keeps the worker that ran it, so its heap did not run out;
  - the engine makes a result only in `lib/Context.js`, in the method that the worker wraps.
- `tests/validation/path-edge-limit.spec.ts` and `tests/validation/repetition-paths.spec.ts`: their requests to the worker carry the new bound.
- `docs/api/api-layer.md`: the `503` in the table of errors, and the bound under "Limits of a validation", beside `SHACL_MAX_SHAPE_VISITS`, whose paragraph no longer says that shapes whose every visit keeps a result end only with the heap.
- `docs/architecture/adr-0013-validate-each-visit-of-a-shape.md`: decision 5, the consequence on memory and the options, amended; its row in `docs/architecture/README.md`. ADR 0006 says nothing that the bound makes untrue, and is unchanged. AGENTS.md: `ValidationWorkLimit`.

## Verification

- **The default.** Results that the worker builds for stores of the shapes of `tests/validation/shape-visit-limit.spec.ts` (twelve classes) in which every resource violates five constraints, at 250,000 triples:
  - name, count and date of the wrong datatype, a link to a resource of the wrong class, and neither a code nor a URI, so that `sh:or` fails with both members in its details: 218,351 results, 0.87 per triple, 5 of them at the top level per resource; 8.0 s through `CoreValidationService`, with a peak RSS of the worker of 950 MiB;
  - the same with a code that fails its pattern instead, so that `sh:or` passes and drops the result of its other member: 166,362 results, 0.67 per triple; 7.8 s, 891 MiB.

  The default of 400,000 allows 1.8 and 2.4 times these.
- **The heap per result.** Live heap after garbage collection, sampled every 50,000 results in the worker's function: 742 bytes for a result without a value (`sh:minCount` on a missing path), 749 for a result nested in another's details, 1,230 for the results of the store above, 1,408 for a warning at each level of a chain of nested property shapes, and 1,482 to 1,538 for a result with a literal value, the most. 400,000 results of 1,538 bytes are about 590 MiB.
- **A million results**, through `CoreValidationService` with the default heap of 1,024 MiB, with the time and the worker's peak RSS:

  | store | triples | without the bound | at the default |
  | --- | ---: | --- | --- |
  | 10,000 resources with 4 literal values each, under 25 shapes with `sh:nodeKind sh:IRI` | 50,100 | out of heap after 12.4 s | `ValidationWorkLimit` after 6.2 s, 862 MiB |
  | 50,000 resources with 4 literal values each, under 5 such shapes | 250,020 | out of heap after 13.4 s | `ValidationWorkLimit` after 9.0 s, 1,139 MiB |
  | 1,000 root shapes at one node, each entering a chain of 900 nested property shapes with a warning at each level (900,000 results) | 5,600 | out of heap after 16.7 s | `ValidationWorkLimit` after 6.4 s, 742 MiB |
  | 1,000 focus nodes that share one value whose nested shape fails with 1,000 results | 3,007 | out of heap after 8.0 s | `ValidationWorkLimit` after 2.8 s, 703 MiB |

  Beside the store of 250,020 triples, a bound of 450,000 still ended the validation and one of 500,000 ran out of heap. Two of the three kinds of shapes that ADR 0013 found using up the heap below the visit bound, the chain of warnings and the nested shape at a shared value, now end at this bound; `sh:and` of one shape twice at each level, whose memory grows with the branches in flight, does not.
- **The tests fail without their change:**
  - with the count taken out of the hook, five of the eight tests of `result-limit.spec.ts` fail: the boundary, the nested results, the branches, the default (a bound of 200,000 no longer ends the store) and the million results, which run out of heap. The test of the setting, that of the 500,000 results and that of the engine's file do not depend on it;
  - with a count of the top-level results only, the test of the nested results fails;
  - with either spread back, the test of the 500,000 results fails with `ValidationEngineFailure` (`Maximum call stack size exceeded`), in full or in incremental validation;
  - with a default of 200,000, the test of the realistic store fails.
- `tests/validation/incremental-equivalence.spec.ts` passes.
- The mutation check (`npm run check:mutations`) breaks no line of the count, so it is unchanged.
- The independent review follows on the pull request.

## Remarks

- **Why 400,000.** The default has to leave stores with many violations their report, and end a validation of very many results before the heap does. A store at the default triple limit in which every resource violated five constraints built 218,351 results. Beside a store of that size, the default heap held 450,000 results of the costliest kind and not 500,000, so a larger default would end such a store with the heap again. The margin over the realistic store is therefore 1.8, less than the 2.6 of `SHACL_MAX_SHAPE_VISITS`; a store with more violations per triple gets `503` `ValidationWorkLimit` with the bound's warning, and an operator can raise the bound with the heap.
- The bound counts every result that the engine builds, also those of a member of `sh:or` that it drops because another member conforms, and those of the values of a qualified count: they take the heap until they are dropped.
- Shapes whose memory grows with the branches of `sh:and` that the engine validates at the same time still end with the heap, `503` `ValidationResourceLimit`, as ADR 0013 describes.
- `GET /validation/capabilities` does not report the bound, as it does not report the other two.
