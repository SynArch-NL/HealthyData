# The indexes of the validation worker's datasets stay sparse

## Summary

Issue [#283](https://github.com/SynArch-NL/HealthyData/issues/283). The validation worker loads the triples of a validation into the dataset of `@rdfjs/dataset`, which indexes its quads in plain objects keyed by the numbers of their terms, counted from 1. V8 gives an object whose first integer key is below 1,024 an array of elements longer than that key. An index under a term numbered near 1,000 took about 12 KiB instead of about 200 bytes, and a predicate has such an index under each of its subjects and each of its objects. A full validation therefore needed far more heap for each triple of a predicate numbered between about 300 and 1,023 than the 3.1 KiB that `workerHeapHolds` assumes: with the predicate at 998, a store of 50,880 triples needed 1,328 MiB, more than the default heap of 1,024 MiB.

The worker's datasets now number their terms after 2^16, so that every index starts as a sparse dictionary. A full validation takes the same heap wherever the predicates fall, within what `workerHeapHolds` assumes.

## Changes included

- `src/validation/shacl/worker/engine.ts`:
  - `factory.dataset` makes a `SparseDataset`, a subclass of the package's dataset class that sets its counter of term numbers (`_id`) to `TERM_NUMBER_START` (2^16) before it adds its quads. The package's `match()` makes the dataset of its result through the same constructor, so those datasets start there too.
  - The interface `DatasetCore` types what the subclass reads of the package: `_id` and `add`.
- `tests/validation/engine-fields.spec.ts` checks `_id` and `add` on the package's own dataset.
- `tests/validation/worker-heap.spec.ts`:
  - A dataset of the factory, and the dataset that its `match()` makes, give their first term the number after the start, and no key of their indexes is lower.
  - A full validation of `workerHeapHolds(256)` triples, 50,880, validates in a worker heap of 256 MiB when all but 337 of them have a predicate numbered 998 in the dataset.
- The constant of `workerHeapHolds`, its comment, the README and `.env.example` stay as they were (see Verification).

## Verification

- The heap of a full validation, measured on synthetic data, on Node 22:
  - The data: one predicate with a distinct subject and a distinct string for each triple. Before it, triples of three new terms each give that predicate its number in the dataset. Then one node shape that targets a class, with `sh:minCount 1` on the predicate, and one resource of that class.
  - Each run was a full validation in a fresh worker. The smallest heap that validated was found by bisection to 8 MiB, and the heap per triple follows from the smallest heaps at 100,000 and 250,000 triples.

    | Number of the predicate | Smallest heap, 100,000 triples | Smallest heap, 250,000 triples | Per triple | 250,000 triples on 1,024 MiB |
    | --- | --- | --- | --- | --- |
    | Before: 5 | 272 MiB | 608 MiB | 2.3 KiB | validated in 3.0 s |
    | Before: 299 | 944 MiB | 2,312 MiB | 9.3 KiB | ran out of the heap |
    | Before: 998 | 2,584 MiB | 6,432 MiB | 26.3 KiB | ran out of the heap |
    | Before: 1,100 | 264 MiB | 584 MiB | 2.2 KiB | validated in 3.0 s |
    | After: 5 | 256 MiB | 568 MiB | 2.1 KiB | validated in 3.1 s |
    | After: 299 | 248 MiB | 568 MiB | 2.2 KiB | validated in 2.7 s |
    | After: 998 | 256 MiB | 568 MiB | 2.1 KiB | validated in 3.1 s |
    | After: 1,100 | 256 MiB | 568 MiB | 2.1 KiB | validated in 3.0 s |

  - After the change every position takes about 48 MiB plus 2.1 KiB per triple, no more than before at 5 and 1,100. That lies under the line of `workerHeapHolds`, 58 MiB plus 3.1 KiB per triple, at every size measured: with the predicate at 998, 16,960 triples needed 72 MiB and 50,880 needed 144 MiB. The change does not raise the heap of a full validation at any position, so the figure of `workerHeapHolds` stays.
  - A start of 2^20, tried first, took 40 to 48 MiB more at these sizes (296 to 304 MiB at 100,000 triples, 608 to 616 MiB at 250,000). An index that gets many keys, such as the index of all subjects, becomes an array as long as its largest key: with 200,000 keys it took 12.7 MiB counted from 1, 13.4 MiB from 2^16 and 23.7 MiB from 2^20.
- The new tests fail without the change, each run on a copy of `engine.ts`:
  - With `factory.dataset` as the package's own, the test of the term numbers fails (smallest key 1), and the test of the heap runs out of the worker heap. Without the change that test needs a heap of 1,328 MiB; with it, 144 MiB of the 256 MiB it has.
  - With the subclass setting another field than `_id`, as when the package stops reading it, the test of the term numbers fails.
  - With `match()` making its datasets with the package's class, the test of the term numbers fails on the dataset of `match()`.
  - The field check fails on a dataset without `_id`.
- The full check passed: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`; `npm test` with 2,017 tests in 116 files; `npm run check:mutations` with 16 of 16 mutations rejected.
- The independent review follows on the pull request.

## Remarks

- The subclass relies on three internals of `@rdfjs/dataset` 2.0.3, which `package.json` pins to that version: the counter `_id`, a constructor that adds its quads with `add`, and a `match()` that makes its result with `new this.constructor(quads)`. A version that changes one of them fails the field check or the test of the term numbers.
- The data of these measurements differ from those behind the figure of 3.1 KiB (`docs/commits/2026-12-19-request-bounds.md`), which had resources of 12 classes, so the figure of 2.1 KiB does not replace it.

## Merge of `main`

`main` was merged after #279, which evaluates repetition paths in the worker (#194) and changed `engine.ts` and `tests/validation/engine-fields.spec.ts` too.

- **The conflict:** one, in the import list of `tests/validation/engine-fields.spec.ts`, where this branch imports the type `DatasetCore` and #279 the class `Edge`. Both stay.
- **`engine.ts`:** merged without a conflict. The repetition step of #279 makes its datasets through `match()` of the worker's datasets, so they number their terms after the start too.
- **Checks after the merge:** the typecheck, and the specs of the engine's fields, the worker heap, the repetition paths and the source rules. Then the full check.

