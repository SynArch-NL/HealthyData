# The indexes of the validation worker's datasets stay sparse

## Summary

Issue [#283](https://github.com/SynArch-NL/HealthyData/issues/283). The validation worker loads the triples of a validation into the dataset of `@rdfjs/dataset`, which indexes its quads in plain objects keyed by the numbers of their terms, counted from 1. V8 gives an object whose first integer key is below 1,024 an array of elements longer than that key. An index under a term numbered near 1,000 took about 12 KiB instead of about 200 bytes, and a predicate has such an index under each of its subjects and each of its objects. A full validation therefore needed far more heap for each triple of a predicate numbered between about 300 and 1,023 than the 3.1 KiB that `workerHeapHolds` assumed: with the predicate as the 998th term of the dataset, a store of 50,880 triples needed 1,328 MiB, more than the default heap of 1,024 MiB.

The worker's datasets now number their terms after 2^16, so that every index starts as a sparse dictionary. A full validation takes the same heap wherever the predicates fall. Measured again, it takes about 1.9 to 2.3 KiB per triple instead of 3.1 KiB, which included the dense indexes, so `workerHeapHolds` now gives 347,520 triples for the default heap of 1,024 MiB instead of 254,400.

## Changes included

- `src/validation/shacl/worker/engine.ts`:
  - `factory.dataset` makes a `SparseDataset`, a subclass of the package's dataset class that sets its counter of term numbers (`_id`) to `TERM_NUMBER_START` (2^16) before it adds its quads. The package's `match()` makes the dataset of its result through the same constructor, so those datasets start there too.
  - The interface `DatasetCore` types what the subclass reads of the package: `_id` and `add`.
- `src/config/env.schema.ts`: `workerHeapHolds` gives (heap − 64) × 362 triples instead of × 265, and the start warning advises the heap by the same rule (see Verification).
- `README.md` and `.env.example`: the heap per triple, the rule of the warning, and the peak of the worker's process.
- `tests/validation/engine-fields.spec.ts` checks `_id` and `add` on the package's own dataset.
- `tests/validation/worker-heap.spec.ts`:
  - The values of `workerHeapHolds` and of the start warning that the test pins follow the new rule.
  - A dataset of the factory, and the dataset that its `match()` makes, give their first term the number after the start; no key of their indexes is lower, nor below 1,024, the bound of V8's dense elements.
  - A full validation of `workerHeapHolds(256)` triples, 69,504, validates in a worker heap of 256 MiB when all but 337 of them have the 998th term of the dataset as their predicate.

## Verification

- The heap of a full validation by the position of its predicate, measured on synthetic data, on Node 22:
  - The data: one predicate with a distinct subject and a distinct string for each triple. Before it, triples of three new terms each make that predicate the nth term of the dataset, which counted from 1 is numbered n. Then one node shape that targets a class, with `sh:minCount 1` on the predicate, and one resource of that class.
  - Each run was a full validation in a fresh worker. The smallest heap that validated was found by bisection to 8 MiB, and the heap per triple follows from the smallest heaps at 100,000 and 250,000 triples.

    | Position of the predicate | Smallest heap, 100,000 triples | Smallest heap, 250,000 triples | Per triple | 250,000 triples on 1,024 MiB |
    | --- | --- | --- | --- | --- |
    | Before: 5 | 272 MiB | 608 MiB | 2.3 KiB | validated in 3.0 s |
    | Before: 299 | 944 MiB | 2,312 MiB | 9.3 KiB | ran out of the heap |
    | Before: 998 | 2,584 MiB | 6,432 MiB | 26.3 KiB | ran out of the heap |
    | Before: 1,100 | 264 MiB | 584 MiB | 2.2 KiB | validated in 3.0 s |
    | After: 5 | 256 MiB | 568 MiB | 2.1 KiB | validated in 3.1 s |
    | After: 299 | 248 MiB | 568 MiB | 2.2 KiB | validated in 2.7 s |
    | After: 998 | 256 MiB | 568 MiB | 2.1 KiB | validated in 3.1 s |
    | After: 1,100 | 256 MiB | 568 MiB | 2.1 KiB | validated in 3.0 s |

  - After the change every position takes about 48 MiB plus 2.1 KiB per triple between these sizes, no more than before at 5 and 1,100: the change raises the heap of a full validation at no position of a predicate. With the predicate as the 998th term, 16,960 triples needed 72 MiB and 50,880 needed 144 MiB.
  - A start of 2^20, tried first, took 40 to 48 MiB more at these sizes (296 to 304 MiB at 100,000 triples, 608 to 616 MiB at 250,000). An index that gets many keys, such as the index of all subjects, becomes an array as long as its largest key: with 200,000 keys it took 12.7 MiB counted from 1, 13.4 MiB from 2^16 and 23.7 MiB from 2^20. A start of 2^16 costs a large index something too, as its array keeps the slots below the start: 8,000 consecutive keys took 833 KiB from 2^16, against 81 KiB from 1. The figures of a full validation above and below include that cost, and are lower than before everywhere.
- The figure of `workerHeapHolds`, measured again, as #283 asks:
  - The data behind the figure of 3.1 KiB ([`2026-12-19-request-bounds.md`](2026-12-19-request-bounds.md)), rebuilt: resources of 12 classes, 96 property shapes, and ten triples per resource. The smallest heap, shapes first, by bisection to 8 MiB:

    | | 100,000 triples | 250,000 triples | 500,000 triples | Line |
    | --- | --- | --- | --- | --- |
    | Before | 368 MiB | 872 MiB | 1,736 MiB | about 3.4 KiB per triple |
    | After | 200 MiB | 488 MiB | 944 MiB | about 18 MiB plus 1.9 KiB per triple |

  - With the data before the shapes, 250,000 triples needed 664 MiB before and 488 MiB after. So the figure of 3.1 KiB included the dense indexes. After the change, 1,024 MiB held 520,000 of these triples (560,000 ran out of it) and 2,048 MiB held 1,050,000 (1,120,000 ran out). At 250,000 triples on 1,024 MiB, the worker's process peaked at about 750 MiB, against about 1,045 MiB before.
  - The smallest heaps after the change at 100,000 and 500,000 triples were measured twice, with the same result.
  - The data of the first table, with the predicate as the 998th term, take more per triple: 256, 568, 856 and 1,736 MiB at 100,000, 250,000, 374,400 and 773,760 triples, about 28 MiB plus 2.26 KiB per triple.
  - The rule keeps its margin of 25%, now on 2.26 KiB: (heap − 64) × 362 triples, 347,520 for 1,024 MiB and 718,208 for 2,048 MiB. A margin of 25% on 2.1 KiB, the slope of those data between 100,000 and 250,000 triples, would give × 390: 374,400 triples for 1,024 MiB, which needed 856 MiB, and 773,760 for 2,048 MiB, which needed 1,736 MiB: a margin of about 20% of the triples.
- The new tests fail without the change, each run on a copy of `engine.ts`:
  - With `factory.dataset` as the package's own, the test of the term numbers fails (smallest key 1), and the test of the heap runs out of the worker heap. With the change, that test's 69,504 triples need 184 MiB of the 256 MiB it has (176 MiB runs out).
  - With the subclass setting another field than `_id`, as when the package stops reading it, the test of the term numbers fails.
  - With `match()` making its datasets with the package's class, the test of the term numbers fails on the dataset of `match()`.
  - With `TERM_NUMBER_START` at 500, the test of the term numbers fails on the bound of 1,024 (smallest key 501). Without that assertion, the test passed with starts of 26, 100 and 500.
  - The field check fails on a dataset without `_id`.
- The full check passed: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`; `npm test` with 2,030 tests in 117 files; `npm run check:mutations` with 16 of 16 mutations rejected.
- Own review: two reviewers, one for correctness and tests and one for security and documents, and a third agent that tried to refute each finding and measured again. One P2 and five P3s, all fixed:
  - P2: the figure of `workerHeapHolds` was not measured again, as #283 asks, and included the dense indexes. It is now measured again and corrected (above).
  - P3: the test of the term numbers measured against `TERM_NUMBER_START` only, so a start from 26 to 1,022 passed. It now asserts the bound of 1,024 too.
  - P3: the datasets of `match()` take longer to make; the trade-off is named in the Remarks.
  - P3: the note named an internal the subclass does not rely on; the Remarks name the three it does.
  - P3: "a predicate numbered 998" held only when counted from 1; the test and this note speak of the 998th term.
  - P3: the cost of a start of 2^20 read as the size of an index, and the cost of 2^16 for a large index was not named. Both are corrected, in `engine.ts` and above.
  - Nothing for security, and nothing outside the diff from P2 up.
- The external review follows on the pull request.

## Remarks

- The subclass relies on three internals of `@rdfjs/dataset` 2.0.3, which `package.json` pins to that version: the constructor, called without quads, numbers no term; `add` numbers a new term after `_id`; and `match()` makes its result with `new this.constructor(quads)`. A version that changes one of them fails the field check or the test of the term numbers.
- The datasets of `match()` are `SparseDataset`s too, so they start as dictionaries, and making a small one takes longer. A full validation of 250,000 triples of the rebuilt data, on 1,024 MiB and three runs each, took 5.67 s instead of 5.26 s with the data before the shapes, 8% more, and 5.65 s instead of 5.76 s with the shapes first, 2% less. A variant whose `match()` results count from 1 kept the heap and the time of before, but its large results take dense storage again for a moment. The change keeps one class for all the worker's datasets.

## Merge of `main`

`main` was merged after #279, which evaluates repetition paths in the worker (#194) and changed `engine.ts` and `tests/validation/engine-fields.spec.ts` too.

- **The conflict:** one, in the import list of `tests/validation/engine-fields.spec.ts`, where this branch imports the type `DatasetCore` and #279 the class `Edge`. Both stay.
- **`engine.ts`:** merged without a conflict. The repetition step of #279 makes its datasets through `match()` of the worker's datasets, so they number their terms after the start too.
- **Checks after the merge:** the typecheck, and the specs of the engine's fields, the worker heap, the repetition paths and the source rules. Then the full check.

