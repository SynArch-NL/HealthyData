# Incremental validation reads the nodes that a write reaches once

## Summary

Issue [#319](https://github.com/SynArch-NL/HealthyData/issues/319). With `SHACL_INCREMENTAL_VALIDATION=true`, a write reads the affected part of the dataset by the read patterns of the shapes. It followed each pattern on its own, so patterns that share steps read the same nodes from the database again, once for each. Nested shapes have thousands of patterns, and under such shapes an incremental validation took longer than the full validation that it replaces.

The patterns are now followed together, and a write reads the nodes that it changes and reaches, whatever the number of patterns. The affected focus nodes and the triples that are validated stay the same. The reads have a budget that grows with the store. Above it the write is validated in full, so that data that leads along very many ways does not make a write take many times as long as its full validation.

## Changes included

- **`src/validation/shacl/core-incremental.ts`:**
  - `patternPlaces` puts the patterns of a model together, once for each model: patterns that begin with the same steps share their places. The predicates are numbered (`ValueSet`), so no map has a long IRI as its key;
  - `walk` goes over the dataset from place to place, on from a focus node (`waysOn`) or back from a changed triple (`waysBack`), with one read for all steps that can follow in a direction. It passes every predicate to one call of `triplesWithObjects`, which already took a list;
  - `affectedFocusNodes` starts only at the places where a pattern reads the predicate of a changed triple, and goes back together from the places that are read at the same nodes;
  - a walk reads the triples of a node once, and those that point at it once for each predicate (`readsOnce`), unless it asks for more than 10,000 pairs of a node and a predicate at once, which takes longer to look up than to read again. A backward read of a pattern has a place of its own, so that it is one read with the steps that go on along the same triples;
  - a walk works out the key of a term, and looks a long predicate up, once (`oncePerTerm`), however many places lead to them, as both take time in proportion to the length;
  - `plannedReader` finds the inserted triples of a dry run by their subject and object, and by the predicate of those that point at a node, instead of going through all of them at each read;
  - `ReadBudget` ends the reads (`CostlyChange`) where, by its count, they take longer than the full validation of the store. Its unit is a triple of that validation: the triples of the store plus 10,000, of which a read takes 150, and each triple that it gives, that a walk goes along, or thousand characters of the values that it asks for or gives a quarter.
- **`src/validation/shacl/core-validation.service.ts`:** a `CostlyChange` is a reason to validate in full, with its own line in the log.
- **Tests:**
  - `tests/validation/pattern-reads.spec.ts` (new): a differential test over 2,000 random sets of patterns, datasets and changes against each pattern followed on its own; the number of reads for many patterns, many changed properties and backward reads; the nodes that a walk starts from; one read for each node of the subgraph, and for the triples that point at it; the inserted triples of a dry run; the budget; and that the places are made once for a model;
  - `tests/validation/validation-logging.spec.ts`: a write whose reads pass the budget is validated in full, is refused when it violates a shape, and logs the reason, and in a larger store is validated incrementally;
  - `tests/validation/value-set.spec.ts`: the keys with IRIs of 20,000 characters, each worked out once.
- **`docs/architecture/incremental-validation.md`:** "Reads" and "Bound on the reads", the fallback, and the tests under "Evidence".

## Verification

- **Whole writes,** through `POST /triples/batch` against PostgreSQL 16, with a nested schema of 12,880 triples: 200 node shapes of 20 property shapes, two levels of shared node shapes, and values down to the leaf shapes. Under 100 property IRIs `main` validates this schema incrementally. Under 1,000 it validates it in full, which gives the times of a full validation:

  | Write | `main`, incremental | Full validation | Now, incremental |
  | --- | ---: | ---: | ---: |
  | 20,000 triples into the empty store | 195 s | 4.3 s | 3.8 s |
  | then 6,000 triples, the values of those values | not measured | 3.0 s | 3.1 s |
  | 1 triple | 3.4 s | 1.9 s | 0.15 s |
  | 1 value at a leaf shape | not measured | 1.9 s | 0.2 s |
  | 100 values at leaf shapes | not measured | 2.0 s | 0.4 s |
  | 2,000 triples | 69 s | 2.5 s | 0.6 s |
  | 10,000 triples | 301 s | 4.4 s | 2.3 s |

- **Other shapes and stores,** the two functions against PostgreSQL, on stores of 160,000 to 210,000 triples with inverse paths, object targets, flat shapes, and nodes with thousands of referrers. Ten writes gave the same focus nodes and triples as the code of `main`, none in clearly more time or memory. An eleventh, of a whole store of 210,000 triples under nested shapes, passed the budget and is validated in full; without a budget it gave the same as well. For example:

  | Write | `main` | Now |
  | --- | ---: | ---: |
  | the name of a person whom 6,000 others refer to | 6.8 s | 1.4 s |
  | the label of a user of 800 resources | 2.8 s | 0.1 s |
  | a whole store of 200,000 triples under flat shapes | 2.2 s | 2.3 s |

- **What the budget is for.** A tree of data in which every way along the shapes leads to one node, from a node of its own, and a write of one triple at that node. The reads of each write passed the budget in the first store:

  | Store | Shapes | Full validation | Now |
  | ---: | --- | ---: | ---: |
  | 196,000 triples | seven levels of four properties, with the change of #309 | 1.8 s | 3.6 s |
  | 11,000 triples | eight levels of two properties | 0.1 s | 0.2 s |

- **Data that points at itself.** A node with every property of a deep schema, at itself, leads along every way of the shapes as well, but a walk reads it once. In stores of 100,000 to 200,000 triples, under four levels of eight or seven of four properties:

  | Write | Full validation | Now |
  | --- | ---: | ---: |
  | one triple at such a node | 1.8 s | 0.3 s |
  | the same, and 100,000 triples point at the node | 2.5 s | 0.3 s |
  | the same, with 80 literals of 100,000 characters at the node, and inverse paths | 1.8 s | 1.2 s |
  | a dry run of 55,000 inserts | 3.5 s | 2.5 s |

  On `main`, 33 triples under four levels of eight properties, which it validates incrementally, took between 39 and 94 s in two runs; they take 0.2 s now. The longest block of the main thread was that of the full validation, or less.
- **The places,** for models that `analyzeShapes` gives: 353,011 patterns of three levels of 70 properties take 30 ms and 4 MB, and 17,501 patterns behind a path of 500 steps 71 ms and 2 MB.
- **The same results as `main`:** 120,000 random cases with literals of every kind, long IRIs, dry runs and nodes that cannot be read.
- **The tests fail without their part:** each of some thirty parts left out fails one or more of the new tests. The code of `main` passes the differential test and fails the count of the reads.
- **Checks:** `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: @@N@@ tests passed, 132 files; `npm run check:mutations`: 16 of 16 mutations rejected.
- **The independent review.** The first version, which followed a tree for each predicate, had one reviewer for all lenses. After it, reviewers for each lens (correctness and edge cases; tests and documentation; security) looked at that version and at the present one, and another tried to refute each finding and looked at the fixes, for part of them after they were made.
  - **No focus node, triple or verdict differs** from those of `main`: in 160,000 random cases of the reviewers' own, repeated with their programs on the final code, and with a random small budget that ended the reads anywhere.
  - **What they found, fixed:** the reads grew with the changed predicates; the trees and the keys of the first version took much memory and time for long paths and long IRIs, so the patterns now share places and have numbers; the reads had no bound, and the budget then left out the length of values and the inserted triples of a dry run; triples that point at a node were read again at each place; and several texts promised more than was measured.
  - **What stays,** below P2: one budget for both functions is not tested as such; and the remark on the OpenAPI document below.

## Remarks

- The description of `storedShapes.validation` in the OpenAPI document still says that `incremental` validates only what a write can affect, without the two exceptions that `docs/api/api-layer.md` names. It left out the one for a literal that cannot be looked up before this change too. It stays, so that this change leaves the document that clients compare as it is.
- The order of the focus nodes and of the triples of the subgraph can differ from before. The report has a fixed order of its own.
- The budget has no setting. Its numbers come from measurements: a read takes about 1.3 ms, and a full validation about 9 µs for each triple of a store that its shapes hardly touch, the least that it takes.
