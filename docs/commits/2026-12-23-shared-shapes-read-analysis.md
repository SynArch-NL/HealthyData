# The read analysis works out what a shape reads once

## Summary

Issue [#309](https://github.com/SynArch-NL/HealthyData/issues/309). The read analysis of incremental validation (`analyzeShapes` in `src/validation/shacl/core-read-patterns.ts`) collects a shape at each node that it applies at, and gives up above a bound on its work, after which every write validates in full (#77, #310). At each node it read the triples of the shape again, walked its lists, expanded its paths and copied the set of the shapes around it, and counted all of that. A nested schema whose node shapes share shapes therefore exceeded the bound although its read patterns are modest: 200 node shapes of 20 property shapes each over 1,000 property IRIs, with two levels of shared shapes below them (12,880 triples, 25,028 read patterns), needed 1,370,166 units against a bound of 357,600.

What a shape reads from the node that it applies at is the same at every node. Now the analysis works that out once, when it first collects the shape, and at each other node counts only what it reads there. The schema above takes 325,796 units, and the variant of the issue, 100 node shapes of 30 property shapes, 261,496 of 293,600; both are analysed incrementally. The bound keeps its values, the read patterns do not change, and no shapes take more work than before.

## Changes included

- **`src/validation/shacl/core-read-patterns.ts`:**
  - `workOut` gives what a shape reads from its node (`ShapeReads`): whether it reads all triples of the node, the step sequences of its paths, whether it reads the `rdf:type` of its value nodes, the shapes that apply there, and its object targets. `collect` calls it the first time and applies the result at each node. A shape without a path has one step sequence, without steps, so both kinds of shape take the same route.
  - The first collection of a shape counts what every collection counted before: one unit, its triples, the shapes around it, its lists and its paths. At another node it counts one for each step sequence plus its steps and one for each object target, and at least one.
  - A recursive shape is found among the shapes that are being collected for the first time, instead of in a set that is copied for each shape. When the first collection of a shape has ended, it has reached every shape below it, so no later one can find a recursion there.
  - The nodes that a shape is collected at are numbers kept with the shape, in a set from the second one on, and a prefix is found by its last step and then by the prefix before it, instead of both by a text made of two numbers. The steps of a read pattern are an array made at its length. A unit now buys more entries of these maps than before; without this, the largest structures took up to twice the memory at the same bound.
- **`tests/validation/read-analysis-bound.spec.ts`:**
  - the two schemas of the issue are analysed, with 25,028 read patterns each;
  - a shape that applies at the focus node through a node shape, and then at other nodes through a property shape, reads the same from each: every kind of read is in it;
  - a recursion below a shape that is worked out already, at a node where it was not collected before, is a recursive shape;
  - a qualified value shape of a shape without a path reads nothing, as before;
  - the count of the work: the path operands and lists of a shape count once, however many nodes it applies at, and so do its triples. These three structures gave up before. The paths and the lists have a new structure that only their part takes above the bound, and so do the parts that count at each node after the first: the steps of a sequence, a sequence without steps, an object target, and one unit at least;
  - the test of a set that refuses an entry has one shape at 30 nodes, since each shape has its own set.
- **`docs/architecture/incremental-validation.md`:** "Bound on the analysis" says what counts once and what counts per node, what a schema that shares shapes takes, and at which depths nested property shapes now reach the bound. "Evidence" names the new tests.

## Verification

- The full check: `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 2,339 tests passed, 129 files; `npm run check:mutations`: 16 of 16 mutations rejected, before a last rewording of one comment.
- **The read patterns do not change.** Each comparison is with the code of `main` (558f78b), and covers whether the model is incremental, the reason, the read patterns in order and the shape subjects:
  - a temporary wrapper compared each analysis of the 23 unit suites that analyse shapes: 6,366 analyses of 6,020 different sets of shapes. All are the same but five, which exceeded the bound on `main` and are analysed now: the two schemas of the issue and the three structures whose triples, paths or lists now count once;
  - 61,000 random sets of shapes, with shared and nested shapes, every path operator, lists, recursive shapes, malformed and cyclic lists, unknown constructs, paths without bound and disjoint qualified shapes: every set below the bound of `main` gives the same model, 39,632 of them incremental, and every other one gives up for the same reason. None that is incremental takes more units than on `main`, and most take fewer. One exceeded the bound on `main` and is analysed now;
  - for the shapes that `main` gives up on at its bound and that are analysed now, the model is that of `main` with its bound lifted: the two schemas of the issue, that random set, and 97 of 300 random schemas of two to four levels of shared shapes. 186 of the 300 still give up. In a sample of 80, the read patterns alone took more than half of the bound in each of the 48 that still give up.
- **The new tests fail without the change.** On `main`, the two schemas and the three structures that count once give up. Leaving out one part of the new code at a time fails the test of that part: the recursion check, each kind of read at another node, and each part of the count. The triples of a shape count once, and on their own they cannot reach a bound that has a share for each of them, so their test has a structure that takes 99% of its bound without them.
- **Time and memory**, for structures that reach the bound: the best of three runs in a fresh process, and the heap in use, after a garbage collection, when the analysis gives up.

  | Structure | Before | Now |
  | --- | --- | --- |
  | The first schema of the issue | 102 ms, gives up | 76 ms, analysed |
  | An alternative path at each of 30 levels | 14 ms | 6 ms |
  | A sequence path of 30 alternatives | 4 ms | 4 ms |
  | A chain of 5,000 nested node shapes | 21 ms | 8 ms |
  | At the maximum: 5,000 nested shapes at each of 5,000 nodes | 2.4 s, 171 MB | 0.7 s, 114 MB |
  | The same at 2,500,000 shape triples | 2.5 s, 192 MB | 0.9 s, 135 MB |
  | At the maximum: two alternative paths of 4,000 steps, one below the other | 1.2 s, 378 MB | 1.1 s, 373 MB |
  | At the maximum: 3,000 property shapes with a path each at each of 3,000 nodes | 1.9 s, 338 MB | 1.5 s, 388 MB |
  | At the maximum: 5,000 nested shapes with `sh:class` at each of 5,000 nodes | 2.4 s, 96 MB | 1.1 s, 118 MB |
  | At the maximum: a chain of 1,500 nested node shapes at each of up to 5,000 nodes | 0.2 s, 25 MB | 0.6 s, 135 MB |

  The longest time of the structures measured goes from 2.5 s to 1.5 s, and the most heap from 378 to 388 MB. A structure whose cost was mostly repeated triples or nesting now gets further before it gives up, and takes more than it did, within those maxima.
- **The independent review:** two reviewers (correctness and the cost on the main thread; tests and documentation). I checked each finding against the code.
  - **After the fixes and the merge,** another reviewer tried to refute each finding below, and none was refuted; the fixes do what they say, and the merge lost nothing of either side. A security reviewer had no finding on the analysis.
  - **No finding on the model.** 120,000 more random sets of shapes gave no difference from `main`, and 270,000 on the merge.
  - **One P2 that this change made reachable, fixed first in #319.** Incremental validation followed each read pattern on its own and read the same nodes again for each. Under the first schema, which this change lets validate incrementally, a write then took minutes. With #319 a write of one triple takes about 0.2 s under it, against 1.9 s for the full validation before.
  - **Two P2s in the texts, fixed:** the depth at which nested property shapes reach the bound was that of shapes that share one path; and the story of the set that passed its largest size (#310) was told as if it still held.
  - **Four P3s, fixed:**
    - a shape kept a set and arrays of its own even when they were empty. One shape with 1.7 million `sh:node` values took 1,230 MB until it gave up, against 652 MB on `main`; it takes 757 MB now. After this, 28,000 random sets of shapes give the model of `main` again;
    - the time and memory at the maximum in the document did not name the setting that they hold for;
    - the count of a shape's triples has a test again;
    - two comments in the tests.

- **The merge of `main`,** with #315 to #317, #320 and #321, had one conflict, in `docs/architecture/incremental-validation.md` under "Evidence": two neighbouring items, of which this branch changed the first and #320 the second. Each is kept as its branch changed it. No code conflicted. On the merge every check passes, `npm test` with 2,457 tests in 133 files, and `npm run check:mutations` rejects 16 of 16. Under the first schema, through `POST /triples/batch`, a write of one triple takes 0.15 s against 1.9 s for the full validation before, and one of 10,000 triples 2.5 s against 4.4 s.

## Remarks

- **The margin of the two schemas is about 10%.** They take 91% and 89% of their bound. What is left is the read patterns themselves, and one or two units for each shape at each node: three or four shared shapes apply at each of the 1,000 nodes, and read the same there. A schema in which many more shapes with the same reads apply at each node can still exceed the bound. Bounding by what the analysis produces, which the issue also allows, was not needed for the criteria and is left out.
- **The shapes around a shape still count at its first collection**, although the analysis no longer copies them. This keeps a chain of thousands of nested shapes ending in the bound with its reason, rather than at the end of the stack.
- **A chain that is worked out from the bottom.** When the triples of a chain of nested node shapes start at its last shape, each shape is first collected with nothing around it. At another node the analysis then follows the whole chain at one unit per shape. Such a chain of up to about 4,000 shapes is now analysed. A longer one can run out of the stack, and then gives up with the reason that #310 added for it, where it exceeded the bound before. Either way the shapes validate in full.
- **The order of the reasons** to give up did not change in any comparison. Shapes that exceeded the bound before they met another reason, such as a path without bound, may now name that reason.
