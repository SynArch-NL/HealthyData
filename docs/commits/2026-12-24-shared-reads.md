# Incremental validation reads the nodes that a write reaches once

## Summary

Issue [#319](https://github.com/SynArch-NL/HealthyData/issues/319). With `SHACL_INCREMENTAL_VALIDATION=true`, a write reads the affected part of the dataset by the read patterns of the shapes. It followed each pattern on its own, so patterns that share steps read the same nodes from the database again, once for each. Nested shapes have thousands of patterns, and under such shapes an incremental validation took longer than the full validation that it replaces.

The patterns are now followed together, and a write reads the nodes that it changes and reaches, whatever the number of patterns. The affected focus nodes and the triples that are validated stay the same. When the reads take more than those of a full validation, the write is validated in full, so an incremental validation is never much slower than a full one.

## Changes included

- **`src/validation/shacl/core-incremental.ts`:**
  - `patternPlaces` puts the patterns of a model together, once for each model: patterns that begin with the same steps share their places. The predicates are numbered (`ValueSet`), so no map has a long IRI as its key;
  - `walk` goes over the dataset from place to place, on from a focus node (`waysOn`) or back from a changed triple (`waysBack`), with one read for all steps that can follow in a direction. It passes every predicate to one call of `triplesWithObjects`, which already took a list;
  - `affectedFocusNodes` starts only at the places where a pattern reads the predicate of a changed triple, and goes back together from the places that are read at the same nodes;
  - `focusSubgraph` reads the triples of a node once (`readingOnce`);
  - `ReadBudget` ends the reads (`CostlyChange`) above twice the triples of the store plus 10,000, of which a read takes 50 and the triples that it gives, and going along a triple a quarter.
- **`src/validation/shacl/core-validation.service.ts`:** a `CostlyChange` is a reason to validate in full, with its own line in the log.
- **Tests:**
  - `tests/validation/pattern-reads.spec.ts` (new): a differential test over 2,000 random sets of patterns, datasets and changes against each pattern followed on its own; the number of reads for many patterns, many changed properties and backward reads; the nodes that a walk starts from; one read for each node of the subgraph; the budget; and that the places are made once for a model;
  - `tests/validation/validation-logging.spec.ts`: a write whose reads pass the budget is validated in full, is refused when it violates a shape, and logs the reason;
  - `tests/validation/value-set.spec.ts`: the keys with IRIs of 20,000 characters.
- **`docs/architecture/incremental-validation.md`:** "Reads" and "Bound on the reads", the fallback, and the tests under "Evidence".

## Verification

- **Whole writes,** through `POST /triples/batch` against PostgreSQL 16, with a nested schema of 12,880 triples: 200 node shapes of 20 property shapes, two levels of shared node shapes, and values down to the leaf shapes. Under 100 property IRIs `main` validates this schema incrementally. Under 1,000 it validates it in full, which gives the times of a full validation:

  | Write | `main`, incremental | Full validation | Now, incremental |
  | --- | ---: | ---: | ---: |
  | 20,000 triples into the empty store | 195 s | 4.3 s | 3.7 s |
  | then 6,000 triples, the values of those values | not measured | 3.0 s | 3.1 s |
  | 1 triple | 3.4 s | 1.9 s | 0.15 s |
  | 1 value at a leaf shape | not measured | 1.9 s | 0.16 s |
  | 100 values at leaf shapes | not measured | 2.0 s | 0.4 s |
  | 2,000 triples | 69 s | 2.5 s | 0.6 s |
  | 10,000 triples | 301 s | 4.4 s | 2.4 s |

- **Other shapes and stores,** the two functions against PostgreSQL, on stores of 160,000 to 210,000 triples with inverse paths, object targets, flat shapes, and nodes with thousands of referrers. Eleven writes gave the same focus nodes and triples as the code of `main`, none in clearly more time or memory, for example:

  | Write | `main` | Now |
  | --- | ---: | ---: |
  | the name of a person whom 6,000 others refer to | 7.9 s | 1.8 s |
  | the label of a user of 800 resources | 2.8 s | 0.1 s |
  | a whole store of 210,000 triples | 31 s | 5.1 s |
  | a whole store of 200,000 triples under flat shapes | 2.2 s | 2.3 s |

- **The budget.** Nodes that have every property of a deep schema and point at themselves lead along every way of the shapes. With the change of #309, which lets more of such schemas validate incrementally, 11,600 triples under seven levels of four properties took 10.5 s, against 9.9 s for a full validation, and 290 triples 4.1 s against 2.9 s. On `main`, 33 triples under four levels of eight properties, which it validates incrementally, took 94 s; they take 0.2 s now.
- **The places,** for models that `analyzeShapes` gives: 353,011 patterns of three levels of 70 properties take 30 ms and 4 MB, and 17,501 patterns behind a path of 500 steps 71 ms and 2 MB.
- **The same results as `main`:** 120,000 random cases with literals of every kind, long IRIs, dry runs and nodes that cannot be read.
- **The tests fail without their part:** each of fifteen parts left out fails one or more of the new tests. The code of `main` passes the differential test and fails the count of the reads.
@@CHECK@@
@@REVIEW@@

## Remarks

- The order of the focus nodes and of the triples of the subgraph can differ from before. The report has a fixed order of its own.
- The walk back from the changed triples reads a node again when it reaches it by another sequence of steps. The budget bounds that.
- The budget has no setting. Its numbers come from the measurements above: a read takes about as long as a full validation takes for 50 triples.
