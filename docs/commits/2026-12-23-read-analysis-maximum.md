# The bound of the read analysis has a maximum

## Summary

Issue [#310](https://github.com/SynArch-NL/HealthyData/issues/310). The read analysis of incremental validation (`analyzeShapes` in `src/validation/shacl/core-read-patterns.ts`) runs on HD's main thread and gives up above a bound on its work, `readAnalysisBound`: 100,000 units plus 20 for each shape triple (#77, pull request #305). HD reads at most `SHACL_MAX_DATA_TRIPLES` shape triples, a setting that takes any safe integer, so the bound grew with that setting. At 2,500,000 shape triples, of two sets of shapes that reach the bound, one ended after 19 s with a `RangeError` (`Set maximum size exceeded`) instead of the fallback to a full validation, and the other gave up after 17 s with 3.8 GB more heap.

Now the bound has a maximum, `READ_ANALYSIS_MAX_WORK`: 5,100,000 units, the bound for 250,000 shape triples, the default `SHACL_MAX_DATA_TRIPLES`. Shapes of more triples get no larger bound, so at any setting the work that the analysis counts takes no more time and memory than at the default, and the maps and sets whose entries it counts stay below the largest size of a JavaScript `Map` or `Set` (2^24 entries). Shapes at the maximum fall back to a full validation with the reason of the bound, `the read analysis exceeds its bound of 5100000 units of work`. Below 250,000 shape triples the bound is that of before, and nothing else in the analysis changes.

## Changes included

- **`src/validation/shacl/core-read-patterns.ts`, after the review:** the analysis gives up on a `RangeError` (the stack, or the largest size of a set) with the reason `READ_ANALYSIS_EXHAUSTED`, as it does at its bound.

- **`src/validation/shacl/core-read-patterns.ts`:** `READ_ANALYSIS_MAX_WORK`, and `readAnalysisBound` returns at most it.
- **`tests/validation/read-analysis-bound.spec.ts`:**
  - the bound is that of before just below the default `SHACL_MAX_DATA_TRIPLES`, and the maximum at the default, above it, at 2,500,000 shape triples and at the largest setting that the configuration takes (`Number.MAX_SAFE_INTEGER`, which it checks, with one more refused); the maximum is 5,100,000 and below 2^24;
  - at 2,500,000 shape triples, a property shape whose alternative path of 5,000 steps leads to 5,000 nodes, at each of which 5,000 nested shapes without triples apply, gives up at the maximum with the reason of the bound. The analysis remembers each of these 25,000,000 shapes at a node in a set, at two units each. The other shape triples are one triple of a subject that is no shape, repeated: the bound depends on their count.
- **`docs/architecture/incremental-validation.md`:** "Bound on the analysis" states the maximum, why it is there, what it keeps the analysis within, what happened without it, and that the pass over the shape triples is not part of the count. "Evidence" names the new tests.

## Verification

- The full check: `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` against a disposable PostgreSQL 16, and `npm run check:mutations`.
- **The new tests fail without the change.** With `readAnalysisBound` without its maximum, the first test fails on the bound above the default, and the second ends after 19.5 s with `RangeError: Set maximum size exceeded`. With the change, the second takes about 3 s.
- **Measured** once per case in a fresh process, at 2,500,000 shape triples, with four structures that reach the bound: the structure of the test, two alternative paths of 4,000 steps one below the other, a sequence path of 40 alternatives, and an alternative path step on each of 40 levels of nested property shapes. With the maximum they give up in 0.3 to 2.7 s, with 120 to 440 MB more heap. Without it, the first ended with the `RangeError` after 18.7 s, and the second gave up after 17.2 s with 3.8 GB more heap. At 250,000 shape triples, with the bound unchanged, the first two give up in 2.7 and 1.2 s with 220 and 470 MB more heap.
- **The independent review:** one reviewer for all lenses, as the change is small; I checked each finding against the code. No security finding.
  - **One P3 in this note, fixed:** it said that only shapes whose work doubles reached the bound of before. Schemas of a few units per triple reach the maximum at about two million shape triples (Remarks), and `incremental-validation.md` now says so.
  - **One finding from before this change, fixed here** because it is the failure that #310 is about: the nesting of the shapes has no bound of its own. With the bound at its maximum, a chain of about 2,500 or more nested shapes took more of HD's stack than the bound left. The analysis ended with `RangeError: Maximum call stack size exceeded`, and a write that let the instance learn the shapes answered `500`, although the worker validates such a chain.
    - The analysis now gives up on a `RangeError`, with its own reason (`READ_ANALYSIS_EXHAUSTED`), and the shapes validate in full.
    - Two tests guard it. In one, a set of the analysis refuses an entry with the `RangeError` of the stack, and of a set at its largest size; it fails without the change. In the other, a chain of 5,000 nested shapes at the maximum gives up. Whether that chain ends at the bound or at the stack depends on how far V8 has optimized the recursion, so that test accepts either reason; in the full run it ended at the bound.

## Remarks

- **The value of the maximum.** The issue suggests the bound at the default `SHACL_MAX_DATA_TRIPLES`. It is a constant in the code, as the bound is, and not a setting: what the analysis may take on HD's main thread does not depend on how large a store an operator allows. The test ties it to the default of the configuration, so a change of that default shows here.
- **Shapes that lose incremental validation.** Shapes of more than 250,000 triples whose analysis takes more than 5,100,000 units, but less than their bound of before, now validate in full. Schemas that take a few units for each triple reach the maximum at about two million shape triples: 90,000 node shapes of five property shapes each (1,980,000 triples) are still analysed, in 3.3 s, and 100,000 (2,200,000 triples) give up.
- **The pass over the shape triples** is not part of the count, as before: it numbers their subjects and takes time and memory in proportion to them, as reading them does. HD holds the shape triples on its main thread before the analysis starts.
