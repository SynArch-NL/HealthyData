# Incremental validation reads the nodes that a write reaches once

## Summary

Issue [#319](https://github.com/SynArch-NL/HealthyData/issues/319). With `SHACL_INCREMENTAL_VALIDATION=true`, a write reads the affected part of the dataset by the read patterns of the shapes. It followed each pattern on its own, so patterns that share steps read the same nodes from the database again, once for each. Nested shapes have thousands of patterns, and under such shapes an incremental validation took longer than the full validation that it replaces.

The patterns are now followed together, as trees of their steps. From the same nodes, a write takes at most two reads for each sequence of steps that reaches a node, whatever the number of patterns and of changed predicates. The affected focus nodes and the triples that are validated stay the same.

## Changes included

- **`src/validation/shacl/core-incremental.ts`:**
  - `patternTrees` makes two trees of the patterns of a model, once for each model: one from a focus node along the steps, and one from a changed triple back along them;
  - `follow` follows a tree over the dataset. It passes every predicate that can follow to one call of `triplesWithObjects`, which already took a list;
  - `affectedFocusNodes` starts only from the patterns that read the predicate of a changed triple, and follows those that start at the same nodes together. `focusSubgraph` treats a backward read as one more step.
- **`tests/validation/pattern-reads.spec.ts`** (new):
  - a differential test over 2,000 random sets of patterns, datasets and changes, against each pattern followed on its own;
  - the number of reads is the same under 15,501 patterns as under 63, for a write at each level of the shapes, and the same for a write of 50 properties of a node as for one;
  - the trees are made once for a model.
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
- **Other shapes and stores,** the two functions against PostgreSQL, on stores of 160,000 to 210,000 triples with inverse paths, object targets, flat shapes, and nodes with thousands of referrers. Eleven writes gave the same focus nodes and triples as the code of `main`, none in clearly more time or memory, for example:

  | Write | `main` | Now |
  | --- | ---: | ---: |
  | the name of a person whom 6,000 others refer to | 7.3 s | 2.7 s |
  | the label of a user of 800 resources | 3.0 s | 0.15 s |
  | a whole store of 210,000 triples | 30 s | 7.9 s |
  | a whole store of 200,000 triples under flat shapes | 2.2 s | 2.2 s |

- **The trees,** for models that `analyzeShapes` gives: 25,028 patterns take 9 ms and 3 MB. Three levels of 70 properties, 353,011 patterns, take 87 ms and 43 MB; with 80 properties a level the analysis exceeds its bound. One sequence path of 2,000 steps takes 0.9 s and 443 MB. They are made once for the shapes that an instance keeps.
- **The tests fail without their part:** each of ten parts left out fails one or more of the new tests. The code of `main` passes the differential test and fails the count of the reads.
- `tests/validation/incremental-equivalence.spec.ts` passes.
- The check: `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 2,427 tests passed, 132 files; `npm run check:mutations`: 16 of 16 mutations rejected, run before the fixes of the review.
- **The independent review:** one reviewer for all lenses. I checked each finding against the code.
  - **No finding on the result:** 120,000 random cases gave the focus nodes and triples of `main`, and again 120,000 after the fixes below.
  - **Two P2s in the texts, fixed:** the cost of the trees was that of models that the analysis does not give; and the reads were said not to grow with the changed predicates, while each was walked back on its own. The predicates that start at the same nodes now share the walk.
  - **Three P3s, fixed:** the triples of a read stayed in memory while the steps after it were followed; no test covered that the trees are made once; and the description of the pull request left out a condition of a measurement.

## Remarks

- The order of the focus nodes and of the triples of the subgraph can differ from before. The report has a fixed order of its own.
- A node that a write reaches by two different sequences of steps is still read once for each.
