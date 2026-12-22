# The read analysis of incremental validation takes bounded time

## Summary

Issue [#77](https://github.com/SynArch-NL/HealthyData/issues/77). `analyzeShapes` (`src/validation/shacl/core-read-patterns.ts`) derives the read patterns of incremental validation when an instance learns the shapes. It runs on HD's main thread, outside the validation worker and its time limit, and its recursion had no memo and no bound: a shape reached twice at every level, a shape that is both the `sh:node` and the qualified value shape of every level, and an optional or alternative path step at every level of nested shapes made its time double per level, and a sequence path of n alternatives expanded into 2^n step sequences. The steps of the issue reproduce this on `main` (8bac9b9).

Now the analysis collects each shape once per node that it applies at, and counts its work. Above a fixed bound, `READ_ANALYSIS_MAX_WORK` (100,000 units), it gives up and reports `incremental: false` with the reason `the read analysis exceeds its bound of 100000 units of work`; every write then validates in full, as for shapes that read without bound. At a depth of 30, the first three structures of the issue are analysed incrementally with their read patterns, and an alternative path step at every level and a sequence path of 30 alternatives give up with that reason, each well under a second. Below the bound, the read patterns are those of before.

## Changes included

- **`src/validation/shacl/core-read-patterns.ts`:**
  - `collect` remembers each shape with the steps to the node that it applies at, and returns at once for a shape that it has collected there. The check for a recursive shape comes first, as before.
  - The analysis counts its work: each step sequence of a path and each read pattern that it builds counts one unit plus its path steps, and each time it collects a shape at a node counts one unit plus the path steps to that node, the triples of the shape and the shapes that it is nested in. A step sequence is counted before it is built. Above `READ_ANALYSIS_MAX_WORK` the analysis gives up, as it does on an unbounded path.
- **`tests/validation/read-analysis-bound.spec.ts` (new):**
  - the structures of the issue at a depth of 30: a shape reached twice at every level (`sh:and`), a shape that is both the `sh:node` and the `sh:qualifiedValueShape` of every level, and a `sh:zeroOrOnePath` step at every level of nested property shapes, each analysed incrementally with the read patterns that the model gives; a `sh:alternativePath` step at every level and a sequence path of 30 alternatives, which give up with the reason. Each is analysed in under a second;
  - a shape reached at two nodes is collected at both;
  - a chain of 5,000 nested node shapes gives up with the reason;
  - over a store in memory: after a shape write with a sequence path of 30 alternatives, `storedShapes()` names the reason, and the next data write validates in full.
- **`docs/architecture/incremental-validation.md`:** "Read patterns" says that the analysis collects each shape once per node, and a new paragraph, "Bound on the analysis", states the bound, how the work is counted, the reason and the fallback, and which shapes reach it. "Evidence" names the new spec.

## Verification

- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 2,157 tests passed, 125 files.
- `npm run check:mutations`: 16 of 16 mutations rejected.
- **The read patterns below the bound.** A temporary wrapper of `analyzeShapes` recorded each read model that the unit suites of the validation compute (`incremental-equivalence`, `shacl-core-deviations`, `rdf-list`, `shape-cache`, `validation-logging`, `literal-nodes` and `core-validation`): 6,261 analyses of 5,957 different sets of shapes, among them those of the 6,000 random cases of `tests/validation/incremental-equivalence.spec.ts`. On `main` and with the change, each set gives the same model: whether it is incremental, the reason, the read patterns in the same order and the shape subjects. The largest work among them is far below the bound.
- **The new tests fail without the change.** On `main`, none of the five depth tests and the test over the store in memory finishes, and the chain of nested shapes fails with a `RangeError`. Keying the memo by the shape alone fails the test of a shape at two nodes and three of the depth tests; collecting without the memo, under the bound, makes the three incremental depth tests give up; leaving the shapes around a collection out of its work makes the chain fail with a `RangeError` again; and with the step sequences uncounted, the tests of the sequence path do not finish. The test of a shape at two nodes passes on `main`: it guards the key of the memo.
- The independent review follows on the pull request.

## Remarks

- **A constant, not a setting.** The owner decided on a constant or a setting; a constant is the simpler. The bound counts the work in units that each cost about the same, so the time that the analysis can take is proportional to the bound, whatever the structure of the shapes; that is why a collection also counts the triples of its shape and the shapes around it, and a pattern or sequence its steps. The bound is far above the work of the shapes that the tests use.
- **Why the memo changes no pattern.** What `collect` adds for a shape at a node follows from the shape and the steps to the node alone: the patterns, and the reasons to give up other than a recursive shape, do not depend on the route. A second collection at the same node therefore adds nothing that the first did not, and it cannot find a recursion that the first did not: no collection of a shape on a cycle completes, since it reaches itself and gives up first. So below the bound the analysis gives the same model, patterns in the same order, as before.
- **The reason can change above the bound.** Shapes above the bound that also have another reason to give up, such as an unbounded path, may now name the bound instead, depending on which the analysis meets first. Both validate in full.
- **Shapes that no longer validate incrementally.** Shapes above the bound used to be analysed, however long that took; now each write under them validates in full. Besides the structures of the issue, this holds for property shapes nested many levels deep, since each of them is also a root and is collected again at each depth, and for a sequence path of many optional steps, whose step sequences double per step. A chain of thousands of nested shapes, on which the analysis failed with a `RangeError`, now gives up with the reason.
- **Each full validation analyses the shapes again.** As before, the shapes that a full validation reads are analysed after it, also when they gave up before; for shapes above the bound that is work up to the bound.
- **The API contract.** The new reason appears in `GET /validation/capabilities` under `storedShapes.reason` and in the log line of a fallback. `docs/api/api-layer.md` gives examples of the reasons, "a text for people; its wording may change", so it is not changed.
