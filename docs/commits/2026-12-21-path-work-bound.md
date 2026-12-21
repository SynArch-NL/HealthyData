# A validation bounds the edges that its paths follow

## Summary

Issue [#281](https://github.com/SynArch-NL/HealthyData/issues/281). The time of a validation grew with more than the size of the data in two cases, found in the review of #279:

- **Many values of one focus node.** The engine asks the pointer of a property shape's values for its dataset once for each value, and grapoi worked that dataset out from all the paths of the pointer each time. Even a plain predicate path took time that grew with the square of the values: 20,000 values of one focus node took 7.0 seconds, 40,000 took 26.6. #279 kept the dataset only for the pointers of repetition steps.
- **Many focus nodes that reach much of the same data.** A shape whose focus nodes lie on one chain that its repetition path follows, such as `sh:targetClass` over a hierarchy with `[sh:oneOrMorePath ex:partOf]`, follows the rest of the chain from every node: a chain of 4,000 nodes took a minute. A sequence path through one node with many edges does the same. Such a validation used up `SHACL_MUTATION_TIMEOUT_MS` and answered `503` `ValidationTimeout`, without a setting that named the cause.

The worker now works out the dataset of every pointer once, so 20,000 values take 0.26 seconds and 40,000 take 0.41. And a validation is bounded in its work: `SHACL_MAX_PATH_EDGES` (default 2,000,000) is the most edges that the property paths of one validation follow, summed over its shapes and focus nodes. Above it the worker ends the validation, and HD answers `503` `ValidationWorkLimit`, `retryable: false`, with a warning in its log that names the setting. The chain of 4,000 nodes ends after about 16 seconds with the default, and after 0.2 seconds with a bound of 20,000. Making the sum over the focus nodes linear is out of scope, as the issue says: SHACL Core's semantics do not allow it in general.

## Changes included

- `src/validation/shacl/worker/engine.ts`: grapoi's getter of a pointer's dataset (`PathList.prototype.dataset`) is replaced with one that works the dataset out once for each pointer, kept in a `WeakMap`. The paths of a pointer do not change once it is made. The subclass of #279 that did this for the pointers of repetition steps is gone; `pointerAt` makes a pointer of grapoi.
- `src/validation/shacl/worker/paths.ts`:
  - `beginPaths` sets the edges that the current validation may still follow, and `follow` counts them and throws `PathEdgeLimit` below zero. Once a validation is over its bound, every later step of it fails as well, also one that the engine started beside the step that failed.
  - `takeStep`, which the worker installs as every step of a pointer, counts: a repetition step every edge of its walk, also one to a node it has already reached; any other step every path it makes, from one path of the pointer at a time, so that one step from many paths cannot run far past the bound before it counts.
- `src/validation/shacl/worker/validate.ts`: starts the count with the request's bound, and answers `PathEdgeLimit` with the code `ValidationWorkLimit`. After a validation that ends with an error, the worker drops its validator, and the next validation compiles the shapes again: the engine compiles each shape once, on first use, and a compile that an error ended stays empty.
- `src/validation/shacl/worker/protocol.ts`: the request carries `maxPathEdges`, as the worker gets none of HD's settings (ADR 0012); the answer can carry the code `ValidationWorkLimit`.
- `src/validation/shacl/core-validation.service.ts`: sends `SHACL_MAX_PATH_EDGES` with every validation, so the bound holds in both validation modes, in a dry run, an audit and the legacy subject routes; answers the worker's `ValidationWorkLimit` with `503` `SHACL path edge limit exceeded`, and logs a warning with the setting. The worker goes on with the next validation.
- `src/validation/shacl/validation-errors.ts`: the code `ValidationWorkLimit`, not retryable.
- `src/config/env.schema.ts`: `SHACL_MAX_PATH_EDGES`, an integer of at least 1, default 2,000,000.
- `src/common/errors/error-response.dto.ts` and `src/api/error-responses.ts`: the descriptions of the error payload and of the `503` of a validating route name the new code. The OpenAPI document changes only in these texts.
- Tests:
  - `tests/validation/path-edge-limit.spec.ts` (new):
    - the dataset of a pointer is worked out once: in a validation of 2,001 values in this process, grapoi reads 2,007 paths for it, against 4,006,013 when it works the dataset out for each value;
    - 20,000 and 40,000 values of one focus node under a predicate path validate in less than three seconds through `CoreValidationService`;
    - the setting's default and its minimum;
    - a validation whose paths follow as many edges as the bound passes, and one with one edge more answers `503` `ValidationWorkLimit`; the worker goes on, the same process, and the next validation has a bound of its own;
    - a validation that reaches the bound inside the nested shapes of its values, under `sh:node`, `sh:not` and `sh:or`, answers the same, and the worker goes on; the engine validates the members of `sh:or` side by side, and those it started beside the step that ended the validation fail at their next step;
    - after a validation over the bound, a validation with the same shapes gives the right verdict, for a value that conforms and for one that does not, under `sh:or`;
    - the chain of 4,000 nodes with a bound of 20,000 answers `ValidationWorkLimit` in less than a tenth of the mutation timeout;
    - a sequence path through one node, an inverse path and the targets of `sh:targetSubjectsOf` count their edges;
    - a repetition walk counts every edge it follows, not only the nodes it reaches;
    - the chain of 4,000 nodes of the issue with the default bound answers `ValidationWorkLimit`.
  - `tests/path-edge-limit.e2e-spec.ts` (new), in both validation modes: a write and a dry run above the bound answer `503` `ValidationWorkLimit` and write nothing, a write within it passes, and an audit of a store above the bound answers the same code. In the incremental mode the capabilities show that the writes validate incrementally.
  - `tests/validation/repetition-paths.spec.ts`: the request of its validations in this process carries the bound.
  - `tests/validation/report-contract.spec.ts`: the new code carries `code` and `retryable`, as the three others do.
- Documents: the README ("SHACL Core validation": the bound, what counts, its default and the measurements; "Storing shapes": the bound on the sum over the focus nodes), `.env.example`, `docs/api/api-layer.md` (the error code, its status and meaning), [ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md) (a note on the bound and on the replaced getter, with its status and its row in the decision index) and `AGENTS.md` (the codes of the validation layer).

## Verification

- **Many values of one focus node**, under a plain predicate path with `sh:nodeKind sh:IRI` and one literal value, in the worker's validation function in one process:

  | Values | Before | After |
  | ---: | ---: | ---: |
  | 5,000 | 0.38 s | 0.10 s |
  | 10,000 | 1.09 s | 0.16 s |
  | 20,000 | 7.00 s | 0.26 s |
  | 40,000 | 26.6 s | 0.41 s |

- **The chain of the issue**, 4,000 nodes of a class under `[sh:oneOrMorePath ex:partOf]` with `sh:nodeKind sh:IRI`: every node is a focus node whose path reaches the rest of the chain: 8,002,000 edges of the walks, and 8,002,005 counted with those of compiling the shape. In the worker's function the whole validation takes 60.8 s, about 7.5 µs per edge; chains of 1,000 and 2,000 nodes take 3.8 s and 15.7 s for 500,505 and 2,001,005 edges. Through `CoreValidationService`, with the time limit raised to 120 s, it ends with `ValidationWorkLimit` after 0.95 s with a bound of 100,000, 7.9 s with 1,000,000 and 15.9 s with the default of 2,000,000. A sequence `(ex:a ex:b)` from 1,000 focus nodes through one node with 1,000 edges follows 1,001,005 edges; it took 12.9 s before this change, where working out the dataset for each value made it cubic, and 4.1 s after.
- **What the measured stores count.** The store behind the README's heap figures, rebuilt: resources of 12 classes, 96 property shapes (a string with a pattern, an integer, a boolean, a date, a date-time, two language-tagged strings, a link with `sh:class` and `sh:nodeKind`, a string with `sh:in`) and ten triples per resource, validated in full in the worker's function:

  | Triples | Edges | Per triple | Time |
  | ---: | ---: | ---: | ---: |
  | 250,000 | 224,928 | 0.90 | 5.2 s |
  | 520,000 | 467,928 | 0.90 | 11.9 s |
  | 1,050,000 | 944,928 | 0.90 | 23.8 s |

  The change costs these validations no time: 4.83 to 4.99 s at 250,000 triples before, 4.94 to 4.99 s after, three runs each. The store of one predicate with a subject of its own for each triple, under one shape that targets one resource, follows a handful of edges. With the default, `npm test` passes, and its largest validation followed 51,987 edges. The default of 2,000,000 is about 8.9 times what the store at the default triple limit follows, 4.3 times the store of 520,000 triples and 2.1 times the store of 1,050,000, which needs a raised triple limit and heap.
- **The tests fail without the change.** On copies, restored afterwards:
  - without the replaced getter, the count of the dataset test is 4,006,013, the 20,000 values take 7.3 s, and the 40,000 run into the time limit of 10 s;
  - without the count of grapoi's steps, the test of the bound's edge and that of the sequence, the inverse path and the targets fail;
  - with a walk that counts the nodes it reaches instead of the edges it follows, the test of the walk fails;
  - with `edgesLeft <= 0` instead of `< 0`, the test of the bound's edge fails;
  - with a bound that a validation does not set again (`Math.min`), the next validation after a refusal fails;
  - without `beginPaths`, the test of the bound's edge fails, and the chain with the low bound runs into the time limit of 30 s;
  - with the worker's code answered as an engine failure, both tests of the bound fail on the code;
  - with the service stopping the worker on the code, the test of the bound's edge and that of the nested shapes fail;
  - with the service sending the default instead of the setting, the unit tests of the bound fail, and the e2e test fails in both modes on a write that is committed;
  - with a worker that keeps its validator after an error, the test of the same shapes after a validation over the bound fails, and so does that of the bound's edge.
- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` passes 2,052 tests in 119 files after the merge of `main` and the review, `npm run check:lint` finds nothing, and `npm run check:mutations` rejects 16 of 16 mutations.
- Own review on the pull request: two reviewers, for correctness, edge cases and tests and for security, documents and contracts, and a check of each finding against the code and the tests. Five P3s, all fixed:
  - the texts named the property paths as what the bound counts, where the steps that find targets and those of compiling the shapes count too; the README, `api-layer.md`, `.env.example`, the schema's comment and ADR 0006 now name them;
  - the README called the allowance of about eight edges per triple a margin;
  - this note gave a reason for leaving the bound out of the capabilities that the contract does not support;
  - the test and this note said that the engine validates `sh:node` and `sh:not` side by side, which it does only for `sh:or` and its kin;
  - the README did not say that an instance with incremental validation refuses every write to a store whose full validation is over the bound, until it has learned the shapes.

  The review also led to the change of `validate.ts` that drops the validator after an error, with its test.

## Remarks

- **What counts, and why.** Every step of a pointer goes through the step that the worker installed for #194, so it counts there, without another reach into the engine. A step's paths are the values it gives and the nodes the next step starts from, so the count bounds the values that the property shapes of a validation evaluate, the case of the issue, and the work of the steps between, such as a walk that finds few new nodes over many edges. The engine finds the targets of `sh:targetClass` without a step, so they do not count; compiling a validator counts the edges of its shapes, in the first validation with them and again after a validation that ended with an error, so the same request can follow a few more edges on a worker that compiles its shapes.
- **The default.** The unit is about 7.5 µs in the chain case and about 23 µs in the measured store, where the engine spends most of its time on other work. So a bound that ends the chain within the mutation timeout leaves the stores a margin of several times their count. A default of 1,000,000 would end the chain after about 8 s, but leave the store of 1,050,000 triples about 6% below it. A larger `SHACL_MAX_DATA_TRIPLES` can need a larger bound; the README and `.env.example` say so.
- **A new code.** A bound that ends the validation by its own count is neither the triple limit nor the heap, which `ValidationResourceLimit` names, so an operator can tell it from them by the code. The capabilities of `GET /validation/capabilities` do not report the setting: the issue does not ask for it, and the code of the `503` names its cause. The response may gain fields, so it can be added later.
- **Not bounded:** the focus nodes of a shape without property paths, such as a node shape with only `sh:nodeKind`, cost once for each pair of a shape and a focus node, which grows with the shapes times the data, not with the square of what a client that writes data can add.
