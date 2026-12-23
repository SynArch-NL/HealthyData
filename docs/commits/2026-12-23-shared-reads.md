# Incremental validation reads the nodes that a write reaches once

## Summary

Issue [#319](https://github.com/SynArch-NL/HealthyData/issues/319). With `SHACL_INCREMENTAL_VALIDATION=true`, a write reads the affected part of the dataset by the read patterns of the shapes. It followed each pattern on its own, so patterns that share steps read the same nodes from the database again, once for each. Nested shapes have thousands of patterns, and under such shapes an incremental validation took longer than the full validation that it replaces.

The patterns are now followed together, as trees of their steps. A write reads the nodes that it reaches with at most two reads for each sequence of steps, whatever the number of patterns. The affected focus nodes and the triples that are validated stay the same.

## Changes included

- **`src/validation/shacl/core-incremental.ts`:**
  - `patternTrees` makes two trees of the patterns of a model, once for each model: one from a focus node along the steps, and one from a changed triple back along them;
  - `follow` follows a tree over the dataset. It passes every predicate that can follow to one call of `triplesWithObjects`, which already took a list;
  - `affectedFocusNodes` starts only from the patterns that read the predicate of a changed triple, and `focusSubgraph` treats a backward read as one more step.
- **`tests/validation/pattern-reads.spec.ts`** (new):
  - a differential test over 2,000 random sets of patterns, datasets and changes, against each pattern followed on its own;
  - the number of reads is the same under 15,501 patterns as under 63, for a write at each level of the shapes.
- **`docs/architecture/incremental-validation.md`:** "Reads" under "Affected focus nodes and subgraph", and the new test under "Evidence".

## Verification

- **Whole writes,** through `POST /triples/batch` against PostgreSQL 16, with a nested schema of 12,880 triples: 200 node shapes of 20 property shapes, two levels of shared node shapes, and values down to the leaf shapes. Under 100 property IRIs `main` validates this schema incrementally. Under 1,000 it validates it in full, which gives the times of a full validation:

  | Write | `main`, incremental | Full validation | Now, incremental |
  | --- | ---: | ---: | ---: |
  | 20,000 triples into the empty store | 195 s | 4.3 s | 4.0 s |
  | 1 triple | 3.4 s | 1.9 s | 0.2 s |
  | 1 value at a leaf shape | not measured | 1.9 s | 0.2 s |
  | 100 values at leaf shapes | not measured | 2.0 s | 0.4 s |
  | 2,000 triples | 69 s | 2.5 s | 0.7 s |
  | 10,000 triples | 301 s | 4.4 s | 2.8 s |

  Together with the change of #309, under which the schema of 1,000 property IRIs validates incrementally as well, the times are the same within 0.3 s.
- **The trees,** in a process of their own: 24,000 patterns take 11 ms and 2 MB; a million patterns of two steps 0.3 to 0.5 s and 74 to 295 MB, by their shape. They are made once for the shapes that an instance keeps.
- **The tests fail without their part:** each of seven parts left out fails one or both of the new tests. The code of `main` passes the differential test and fails the count of the reads.
- `tests/validation/incremental-equivalence.spec.ts` passes.
- The check: `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 2,425 tests passed, 132 files; `npm run check:mutations`: 16 of 16 mutations rejected.
- The independent review follows on the pull request.

## Remarks

- The order of the focus nodes and of the triples of the subgraph can differ from before. The report has a fixed order of its own.
- A node that a write reaches by two different sequences of steps is still read once for each.
