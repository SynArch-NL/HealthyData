# The fingerprint of the stored shapes is read through the indexes of Triples

## Summary

With `SHACL_INCREMENTAL_VALIDATION=true`, every incremental write reads the fingerprint of the stored shapes under the validation lock, and so does every `GET /validation/capabilities` since #267. The query found the SHACL terms in `dtIri` with a `LIKE` on the SHACL namespace, and filtered `Triples` with `"predicateId" IN (…) OR "objectId" IN (…)`: a sequential scan of `dtIri` and of `Triples`, on every write and every poll of the capabilities ([#271](https://github.com/SynArch-NL/HealthyData/issues/271)).

`CoreDatasetRepository.shapeFingerprint` now looks the terms of the shapes up by their IRIs, through the hash index on the values of `dtIri`, and then counts their triples through the indexes on `"predicateId"` and `"objectId"`, two index lookups combined with a `UNION`. Its cost grows with the triples of the shapes, lists and subclasses, not with the store. No index, table or view is added. The fingerprint is the one of before for every store whose IRIs of the SHACL namespace are terms of the shapes; a term of that namespace that decides no shape, such as those of a validation report stored as triples, no longer counts (see Remarks).

## Changes included

- **The terms** (`src/validation/shacl/core-dataset.ts`): `SHAPE_FINGERPRINT_TERMS`, built from the constants that decide the shapes for the validation worker: the SHACL Core parameters and the predicates of the refused extensions (the worker's roots), `sh:NodeShape` and `sh:PropertyShape`, the SHACL classes the worker refuses, and `rdf:first`, `rdf:rest`, `rdfs:subClassOf` and `owl:imports`. A parameter added to `SHACL_CORE_CONSTRUCTS` joins it.
- **The query** (`CoreDatasetRepository.shapeFingerprint`): two statements. The first finds the `valueList` IDs of the terms with `= ANY($2::text[])` (the existing `storedIris`); without any, the fingerprint is `0:0`, as before. The second takes those IDs as one array parameter, `"predicateId" = ANY($1::bigint[])` `UNION` `"objectId" = ANY($1::bigint[])`, so a triple with a term on both sides counts once, as under the `OR` before. Called without an executor, as the capabilities route calls it, both run in one read-only snapshot, as `readShapeTriples` does; a write passes its transaction.
- **Comments** (`src/validation/shacl/core-validation.service.ts`): `storedShapes` and `KnownShapes` describe the read and the terms.
- **Tests.**
  - `tests/shape-fingerprint.e2e-spec.ts` (new): the query of before as a constant; the fingerprint of the shapes of the e2e suites of incremental validation and of paths (a class constraint, a count, a datatype and an `sh:in` list, a sequence path with an inverse step, a node kind and a severity, an `sh:or` list and a subclass), then data with an RDF list that holds a shape class, then two deletions, compared with the query of before after each step, read with and without an executor; one triple by SQL of each term that decides the shapes, taken from `shacl-constructs` and not from `SHAPE_FINGERPRINT_TERMS` (the SHACL Core parameters, the extension roots, the two shape classes, the refused classes, and the list, subclass and import predicates), changes the fingerprint, which ends equal to the query of before; read without an executor, the fingerprint runs in a transaction with `readOnlySnapshot`; a SHACL term that decides no shape, `sh:ValidationReport` and `sh:conforms`, leaves the fingerprint as it is; and, on a store with 50,000 triples that are not shapes and `ANALYZE` run, the plans of the statements that the method runs, with their parameters, have no sequential scan, use `ex_dtiri_value`, `idx_triples_predicateid` and `idx_triples_objectid`, and estimate fewer than 500 rows for each scan of `Triples`. After the file, it deletes the statistics of `dtIri`, `valueList` and `Triples` as the superuser, since TRUNCATE and `ANALYZE` keep the column statistics of an emptied table.
  - `tests/validation/incremental-equivalence.spec.ts` and `tests/onedb-triples/in-memory-onedb.helper.ts`: their datasets in memory compute the fingerprint with `SHAPE_FINGERPRINT_TERMS`, as the repository does.
- **Documents.** `docs/api/api-layer.md`: the cost of `GET /validation/capabilities`. `docs/architecture/incremental-validation.md`: which terms the fingerprint counts, why another term of the SHACL namespace decides no shape, how it is read and what that costs, and the new test under "Evidence".

## Verification

- The full check: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 1,999 tests passed, 116 files; `npm run check:mutations`: 16 of 16 mutations rejected.
- **The tests fail without the change.** Each change was undone on a copy of its file, the file restored afterwards:

  | Undone | Fails |
  | --- | --- |
  | the query of before | `leaves out the SHACL terms that decide no shape`; `reads the terms and the triples through their indexes in a large store`, with a sequential scan of `dtIri` and of `Triples`; `reads in one read-only snapshot when it is called without an executor` |
  | the terms in a `WITH` in one statement, `IN (SELECT …)` on both sides | `reads the terms and the triples …`, with a sequential scan of `Triples` for the predicates |
  | the terms in one statement, `= ANY(ARRAY(SELECT …))` on both sides | `reads the terms and the triples …`, with an estimate of about 20,000 rows for a scan of `Triples` |
  | `UNION ALL` for `UNION` | `gives the fingerprint of the earlier query for the same stored state`; `reads the terms and the triples …` |
  | the predicates only, without the objects | all five |
  | `sh:deactivated` left out of `SHAPE_FINGERPRINT_TERMS` | `counts a triple of each term that decides the shapes`, which names `sh:deactivated` |
  | without an executor, the method's statements on the pool, outside a read-only snapshot | `reads in one read-only snapshot when it is called without an executor` |

- **Measured**, on PostgreSQL 16 with 66,008 triples, of which 8 make up a shape, and 120,021 IRIs, after `ANALYZE`: the query of before ran in about 19 ms, of which 13 ms for its scan of `dtIri` (120,012 rows filtered out) and the rest for its scan of `Triples` (66,000 rows filtered out). The two statements now run in 0.15 ms and 0.11 ms: a bitmap scan of `ex_dtiri_value`, and index scans of `idx_triples_predicateid` and `idx_triples_objectid`. The cost before grows with the store; now it grows with the triples of the shapes.
- Own review on the pull request (three reviewers and a refuter): one P2 and six P3s, all fixed; one finding refuted (the fixed cost of the capabilities route).

## Remarks

- **Why two statements.** With the terms in a `WITH` of one statement, the planner estimates the triples of a predicate it does not know from the number of distinct predicates, which is small in any store, and scans `Triples` for the predicate side. With the IDs as an array parameter it reads the statistics of each ID, as the plan test shows.
- **The terms of the SHACL namespace.** The query of before counted every IRI of the SHACL namespace; the hash index on `dtIri` finds values only by equality, so the terms are now a list. An IRI of the namespace outside it decides no shape: the worker refuses a shape with another `sh:` predicate, and anywhere else such a triple is data, such as a validation report stored as triples, or an annotation of a node of the shapes, as a triple with any other predicate is, which the fingerprint never counted. A write of such a triple still validates in full (`isShapeChange` is unchanged); only the other instances no longer read the shapes again for it. The fingerprint lives in the memory of a process and is compared only with its own reads, so a process of another version on the same database is not affected. The decision is a row in the second table of the decision index (`docs/architecture/README.md`): "The fingerprint of the stored shapes counts the triples of the terms that decide the shapes", which links to "When to validate in full after all" in `docs/architecture/incremental-validation.md`.

## Merge of `main`

`main` brought the report path IRIs (#237), whose row in the second table of `docs/architecture/README.md` was added at the place where this change adds its own. That conflicted. The resolution keeps both rows: the row of #237 first, then the row of this change. The full check ran again after the merge; see the pull request for the counts.
