# Faster writes with full validation

## Summary

Every write validates the complete dataset with SHACL. Measured on a dataset of 147,201 triples (WebArchi models, a copy of a populated test environment), one full validation takes about 6 s:

| Step | Time |
| --- | ---: |
| `CoreDatasetRepository.read` (SQL of `Triples` 0.2–0.3 s, values 0.2 s, building terms) | 1.0–1.4 s |
| copying the triples to the worker (`postMessage`) | ~0.4 s |
| building the RDF dataset in the worker | ~0.65 s |
| `checkShapes` | ~0.3 s |
| the SHACL validation itself | 3.1–3.9 s |
| `appliedShapeIds` (targets per shape) | ~0.45 s |

Three steps in the write paths did more work than necessary:

1. **A commit of `POST /triples/transaction` validated twice:**
   - first the intended end state in memory;
   - after writing, the database once more (`assertDatabase`).

   A commit now validates once: the dataset as written within the transaction. As before, a violation returns 400 `ValidationFailedException` and rolls back the whole transaction. The dry run still validates the intended end state in memory, unchanged.
2. **`mutateTriples` looked up every ID to be deleted in all triples of the dataset** (`before.some(...)` per ID), and `stateHash` looked up every triple in the list of affected subjects (`includes`). With 7,000 deletions in 147,000 triples that took seconds. Both lookups now use a `Set`.
3. **For the legacy subject validation, an all-or-nothing batch ran a query per new subject (`hasBySubject`) and built subject graphs.** With the core validator those graphs are not used: it validates the whole database. With the core validator that work is now skipped; without the core validator the legacy path stays unchanged.

In addition, the heap of the validation worker is configurable with `SHACL_WORKER_MAX_OLD_GENERATION_MB`, default 512 as before. With 512 MiB the worker filled up at around 160,000 triples ("Worker terminated due to reaching memory limit"), far below the default `SHACL_MAX_DATA_TRIPLES` of 250,000. `GET /validation/capabilities` reports the heap as `limits.workerMaxOldGenerationMb`; that is an extra field and therefore backwards compatible.

## Changes included

- `src/validation/env.schema.ts`, `.env.example`: `SHACL_WORKER_MAX_OLD_GENERATION_MB` (64–65536, default 512).
- `src/validation/shacl/core-validation.service.ts`: the worker uses the configured heap, and `capabilities()` reports it.
- `src/infrastructure/onedb-triples/triple.service.ts`:
  - `mutateTriples`: one validation per commit, after writing; the dry run stays the same; the check of the IDs to be deleted uses a `Set`;
  - `createAllOrNothingBatch`: with the core validator no `hasBySubject` and no subject graphs, but `assertDatabase` directly.
- `src/validation/shacl/core-dataset.ts`: `stateHash` looks up affected subjects in a `Set`.
- `README.md`: the heap and how a commit validates.
- Tests:
  - `tests/validation/worker-heap.spec.ts` (new): the default, a custom value, a value that is too small and the report in `capabilities`;
  - `tests/onedb-triples/triple.service.spec.ts`:
    - a batch with the core validator validates once without per-subject work;
    - a dry run validates the end state once and writes nothing;
    - a commit reads the dataset after writing and validates only that;
    - an invalid commit returns `ValidationFailedException`;
    - an unknown delete ID returns 409.

## Verification

- `npm run typecheck` and `npm run build`.
- `npx vitest run tests` against a temporary PostgreSQL 16 (`postgres:16-alpine`): 25 test files, 195 tests passed, including `core-transaction.e2e-spec.ts`.
- Comparison of `main` `45f1402` with this branch, both built (`node dist/src/main.js`) on the same copy of 147,201 triples:

  | Operation | `main` | this branch |
  | --- | ---: | ---: |
  | small change (1 triple removed, 1 added): dry run | 7.2–9.8 s | 7.3–8.8 s |
  | small change: commit | 13.0–18.3 s | 8.5–9.2 s |
  | batch of 7,082 triples (all-or-nothing) | 17.2 s | 9.8 s |
  | deleting 7,082 triples: dry run | 15.6 s | 7.9 s |
  | deleting 7,082 triples: commit | 22.4 s | 8.6 s |

## Indexes

Investigated with `EXPLAIN ANALYZE` on the same dataset:

- **Reading the dataset** for validation is a full scan of `Triples` (0.2–0.3 s) plus value lookups through primary keys (0.2 s). An index does not help there.
- **The subject search route** (`predicateId = ANY … AND objectId = ANY …`, with a cursor) combines the indexes on `predicateId` and `objectId` with a BitmapAnd. For a model of 2,525 resources all 25 pages together take 8.3 ms. With a composite index on `("predicateId", "objectId", "subjectId")` that is 4.1 ms. The gain is small compared to the validation, and the index costs maintenance on every insert. It was therefore not added.
- **Value lookups by exact value** use the hash exclusion index and the unique index on `valueList` (< 0.1 ms).

So the time goes into validating the complete dataset, not into the database.

## Remarks

- On 147,000 triples a small change still takes about 8 s per step: two full validations per change, one in the dry run and one in the commit. Further gains require incremental validation (only what a write touches, and what depends on it) or a dataset that the worker keeps between validations. That follows separately.
- A commit now validates what the database contains, no longer also the end state in memory. The order of errors changes only when an insert itself fails *and* the end state would be invalid: the insert error now comes first.
