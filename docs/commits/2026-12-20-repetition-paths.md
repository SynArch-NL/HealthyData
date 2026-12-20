# A repetition path takes time linear in the data it reaches from a focus node

## Summary

Issue [#194](https://github.com/SynArch-NL/HealthyData/issues/194). shacl-engine follows a property path through grapoi, whose repetition step (`Processor.traverseMore`) keeps a node once for each route that reaches it on a level, and copies everything it has found on each level. On a graph of diamonds the routes doubled with each diamond, and even a chain took quadratic time. Fourteen diamonds took 75 seconds. Once such a shape is stored, a client that may write the path's predicate could make every later write hold the validation lock up to the mutation timeout, or answer `503` beyond it.

As the owner decided on the issue, HD now evaluates `sh:zeroOrMorePath` and `sh:oneOrMorePath` itself, in the validation worker, level by level with one set of the nodes it has reached. HD evaluates a repetition path from a focus node in time linear in the nodes and edges it reaches from there, and evaluates it again for each focus node of the shape. Twenty diamonds now take 8 milliseconds, and a chain of 20,000 nodes 0.34 seconds. Every path gives the values that grapoi gave. A report is at least as close to SHACL Core as grapoi's: it can gain a result where the engine's cache of nested validations dropped one, and under `sh:not` and `sh:xone` a result can also disappear, one that the cache made (Remarks).

## Changes included

- `src/validation/shacl/worker/paths.ts` (new): `takeStep`, a step of a path. A repetition step walks the nodes level by level from all paths of the pointer, with one set of the nodes it has reached and one of those it has followed. `sh:zeroOrMorePath` gives the nodes where the pointer is and every node that one or more edges lead to from them; `sh:oneOrMorePath` only the latter, so a start node only through a cycle. Each value gets one path: the path it starts from, an edge of a mark from that node to itself, and the edge that reached the value. The mark is a hash of the step and of every path of the pointer (Remarks). Every other step goes to grapoi. A repetition step with another form than the engine makes, such as a graph or a third position, ends the validation instead of being evaluated otherwise.
- `src/validation/shacl/worker/engine.ts`:
  - types what the step reads: `PathStep.end`, `MatchDataset`, `GraphEdge`, `GraphPath`, `StepPtr` and `StepMethod`, and grapoi's `Edge`;
  - `engineStep` and `replaceStep` replace grapoi's `PathList.prototype.execute`, which `executeAll` calls for each step of a path. The engine has no option for this, as for `Context.prototype.id`. The module fails at load when grapoi's `PathList` has no `execute` method or `dataset` getter;
  - `pointerAt` gives the pointer that a repetition step returns. It works out its dataset once, where grapoi works it out from all its paths each time it is asked, and the pointers made from it are of its kind.
- `src/validation/shacl/worker/validate.ts`: installs the step, next to the replacement of `Context.prototype.id`. It also applies to the count of `sh:minCount` and `sh:maxCount` results in `report.ts`, and to the engine's resolution of subclasses for `sh:class` and class targets, which uses a zero-or-more step from object to subject.
- Tests:
  - `tests/validation/repetition-paths.spec.ts` (new):
    - 20 diamonds and a chain of 20,000 nodes, with each repetition path, validate through `CoreValidationService` in less than three seconds. This is the shape of the issue, with a literal at the far end that only a complete walk finds. So does a node that a sequence reaches by 3,000 routes, with 3,000 edges of its own, which the step follows once. The test names what was measured;
    - the values that SHACL defines: the focus node for zero or more, and for one or more only through a cycle; inside a sequence, before and after another step; the count of a diamond's values, and of literals that differ only in their datatype or language; and 20 diamonds of subclasses for `sh:class`;
    - HD's step and grapoi's reach the same nodes on 5,000 random graphs: forward and inverse, one or two predicates, pointers with several paths at one node. HD's gives each node one path, apart from the paths of the pointer for zero or more;
    - the reports of the worker with grapoi's step, with HD's, and as SHACL Core has them, with grapoi's step and without the engine's replays of nested validations, for 3,000 random sets of shapes and data. Each run builds a validator of its own. What HD's report lacks of grapoi's, SHACL Core's lacks too, and what it has more, SHACL Core's has too, as multisets; each such result is of `sh:node`, `sh:or`, `sh:not` or `sh:xone`. A case by hand shows one: a violation that grapoi's run missed;
    - a repetition step of another form ends the validation;
    - the files of grapoi and the engine that the step relies on are as they were when it was written: grapoi's `PathList.js`, `Path.js`, `Edge.js` and `Processor.js`, and the engine's `parsePath.js` and `resolveClasses.js`.
  - `tests/validation/engine-fields.spec.ts`: each new typed field, checked on the engine's own pointers, paths, datasets and an edge, and what the step does with them.
  - `tests/validation/incremental-equivalence.spec.ts`: two repetition paths through a diamond and a cycle. They give the same errors in both modes, and the incremental service validates them in full, as before.
  - `tests/source-rules.spec.ts`: `worker/paths.ts` in the list of what the validation process loads.
- Documents: [ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md) (status, the decision on repetition paths, a consequence for reports, and the two options the owner did not choose), its row in the decision index, `docs/architecture/incremental-validation.md` (how a path of unbounded length is evaluated), the README (property paths) and `AGENTS.md` (SHACL validation).

## Verification

- **Times**, in the worker's validation function in one process, as in the issue, with `[sh:zeroOrMorePath ex:p]` and `sh:nodeKind sh:IRI` from `ex:n0`. The tree is a root with 10,000 children, each with one child of its own.

  | Data | Triples | `main` | This change |
  | --- | ---: | ---: | ---: |
  | 10 diamonds | 40 | 0.29 s | 0.007 s |
  | 12 diamonds | 48 | 3.97 s | 0.008 s |
  | 13 diamonds | 52 | 19.3 s | 0.007 s |
  | 14 diamonds | 56 | 75.2 s | 0.008 s |
  | 20 diamonds | 80 | not run: hours | 0.008 s |
  | a chain of 4,000 nodes | 4,000 | 1.76 s | 0.13 s |
  | a tree of 10,000 children | 20,000 | 7.79 s | 0.31 s |
  | a chain of 20,000 nodes | 20,000 | 63.5 s | 0.34 s |

  Through `CoreValidationService`, as the test measures it, with a literal at the end: 20 diamonds 0.008 s, the chain of 20,000 nodes 0.32 to 0.42 s, the node that 3,000 routes reach 0.11 s. A chain of 4,000 nodes of which every node fails a nested shape took 9.7 s on `main`, where the engine's identity of each validation held the whole route. With this change a chain of 20,000 such nodes takes 0.8 s.
- **The same values, and reports at least as close to SHACL Core.** On 20,000 random graphs, HD's step and grapoi's reach the same nodes. On 30,000 random sets of the shapes of the test and data, what HD's report lacks of grapoi's, SHACL Core's lacks too, and what it has more, SHACL Core's has too. 1,395 reports have more results, of `sh:node` and `sh:xone`, and 82 have fewer, of `sh:not` and `sh:xone`. 32 verdicts go from valid to invalid, and 8 from invalid to valid. HD's verdict differs from SHACL Core's in 42 of the 30,000, and grapoi's in 80; in HD's runs only the replays of two validations from the same step from the same paths remain (#102).
- **The tests fail without the change.** On copies, restored afterwards:
  - without the step installed in `validate.ts`, the five time tests fail on the time limit, and so does the test of subclasses;
  - a walk of one level fails four of the five time tests, the values, the subclasses, the comparison with grapoi's step and with its reports, and the case of `incremental-equivalence.spec.ts`;
  - without the paths of the pointer as values of zero or more, the values, the comparison of steps, the refusal test and the comparison of reports fail;
  - without the set of reached nodes, the comparison of steps fails on the paths per node;
  - without the set of followed nodes, the node that 3,000 routes reach fails on the time limit;
  - with the datatype or the language left out of a term's identity in `paths.ts`, the count of the four literals fails;
  - without the walk for `rdfs:subClassOf`, the comparison of reports fails, and so does the test of subclasses; while both runs shared one validator, the comparison passed;
  - without the refusal of another form, its test fails;
  - without the mark, with a mark without the quantifier, or with a mark without the paths of the pointer, the comparison of reports fails on a result that HD's report lacks and SHACL Core's has. The last needed the shape `ex:S14` in the corpus;
  - with grapoi's own pointer instead of the one that works out its dataset once, the two chains fail their time;
  - `engine-fields.spec.ts` fails for `end` deleted from the engine's steps, `extend` taken from a path, and `ptrs` taken from a pointer; `source-rules.spec.ts` fails without `worker/paths.ts` in its list; and `engine.ts` fails at load when it looks for a method that grapoi's `PathList` does not have.
- The full check passes: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`; `npm test` with 116 files and 2,007 tests; `npm run check:mutations` rejects 16 of 16 mutations.
- Own review on the pull request (three reviewers and a refuter): one P2 and seven P3s, all fixed; one finding refuted in part (the set `followed` is needed).
- The external review found that the mark of a repetition step repeated the full text of every term on every path of the pointer, so a long predicate on an edge that many paths share made a text of hundreds of megabytes. The mark now hashes each term once and combines the digests. A time case with 3,000 branches behind an edge of a predicate of 200,000 characters validates in 0.4 s, and fails with the old mark (`ValidationEngineFailure`).

## Remarks

- **The paths of a value.** grapoi gave a value one path for each route, which cannot be kept in linear time. The engine tells validations apart by the paths of the value (`contextId` in `report.ts`). Its cache replays a nested validation without the results of the nested property shapes (#102). So which paths a value gets decides which nested validations the engine replays. A first version gave each value its shortest route. Then two steps shared a validation where grapoi's paths differed: `ex:p*` with a warning and `ex:p+` with a violation, from one focus node with the same nested shape. One random case then passed data that grapoi's run refused. With the mark, two validations share one only when they come from the same step from the same paths, and then grapoi's paths are the same too. Where grapoi's routes of two different steps happened to coincide, such as `ex:p*` and `ex:p+` for most values, the engine validated the nested shape once and replayed it in part for the other. HD validates it again, with the outcome SHACL Core has: a result more under `sh:node`, and under `sh:not` and `sh:xone` also a wrong result less. Two validations from the same step from the same paths still share one, as with grapoi (#102); where a wrong result of `sh:not` was all that kept such data invalid, HD finds it valid. ADR 0006 has this as a consequence. The corpus is built to meet such cases: most of its shapes share one nested shape that fails only through a nested property shape.
- **Where they nest.** HD refuses a repetition around anything but a predicate, and an alternative with a member that is not a predicate (ADR 0006, #116). So a repetition step reaches the engine on its own or as a step of a sequence. In a sequence, the step walks from all paths of the pointer with one set, so `(ex:q [sh:zeroOrMorePath ex:p])` and two repetition steps in a row stay linear in what they reach from a focus node too. A step before the repetition can still give the pointer several paths to one node, as before; such a step is not a repetition step.
- **Out of scope**, as the issue says: the read analysis of #77, the wait in the queue of #165, and the other path forms.
