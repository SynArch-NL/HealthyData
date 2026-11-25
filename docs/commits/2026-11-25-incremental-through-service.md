# The incremental validation tests run through CoreValidationService

## Summary

Issue [#134](https://github.com/SynArch-NL/HealthyData/issues/134). AGENTS.md names `tests/validation/incremental-equivalence.spec.ts` as the guard of "incremental and full validation give the same errors". That spec re-implemented the orchestration (`affectedFocusNodes`, `focusSubgraph`, `validate`) and never called `CoreValidationService.validateChange`, which decides between incremental and full validation and with which shapes.

Three changes to that decision left every test green:
- the fallback for shapes that read without bound;
- a constant shape fingerprint;
- `rdfs:subClassOf` treated as data.

So did two dropped read patterns: the steps of a sequence path after the first, and the empty branch of a nested `sh:zeroOrOnePath`.

The equivalence cases now run through two `CoreValidationService` instances over a dataset in memory. New e2e cases check the fallbacks against the database with two instances. Dedicated cases cover the two read patterns and `isShapeChange`.

## Changes included

- `tests/validation/incremental-equivalence.spec.ts`:
  - **`MemoryDataset`.** It gives the dataset methods the service uses: `read`, `count` and `reader` (by term, as before), and `shapeFingerprint`, computed as `CoreDatasetRepository` computes it (the count and the highest ID of the triples with a SHACL or structure IRI as predicate or object).
  - **`throughService`.** It prepares and runs each comparison:
    1. the incremental service audits the stored dataset, which makes it learn the shapes as an instance does;
    2. it validates the change as a dry run (`validatePlanned`) and as written (`assertWritten`);
    3. a service with incremental validation off validates the written change in full.
  - **The random cases and `expectSameErrors`** both run through it. The random case also checks that at least three in four of the incremental validations validate a subgraph rather than fall back.
  - **Template S13** was `sh:in` with all six nodes on `[sh:zeroOrOnePath ex:p]`, so it could never be violated. It is now `sh:path (ex:r [sh:zeroOrOnePath ex:p]); sh:in (ex:n0 ex:n1 ex:n2 ex:n3)`.
  - **New cases:**
    - shapes that read without bound, validated in full;
    - a planned `rdfs:subClassOf`, validated in full;
    - a dry run with a deletion under shapes that read without bound, validated in full without the deleted triple;
    - a sequence path of three steps, changed at its second and third step;
    - the value node before a nested `sh:zeroOrOnePath` and the one after it;
    - a unit test of `isShapeChange`.
- `tests/incremental-orchestration.e2e-spec.ts` (new): incremental validation on, two instances that share the database.
  - A write under shapes that read without bound (`sh:oneOrMorePath`) is refused.
  - An instance validates with the shapes the other instance changed.
  - After a shape write that failed and was rolled back, a data write is validated with the stored shapes.
  - A dry run that adds `rdfs:subClassOf` reports the violation it causes.
  - An instance validates with the shapes after the other instance adds a subclass, or types a class as a node shape (structure triples in the fingerprint, as predicate and as object).
  - After a dry run that removes a constraint, the instance keeps the stored shapes, not the planned ones.
- `docs/architecture/incremental-validation.md`, "Evidence": what the tests cover now. It no longer says that every broken variant failed the random cases.
- AGENTS.md, "Rules": the row of the incremental rule names these tests and the known differences between the modes (#74, #76).

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 77 files, 844 tests, with `main` merged in.
- The random case compared 5,999 cases, 584 of them invalid. Of their 11,998 incremental validations, 11,522 validated a subgraph.
- Each change below was applied alone to the production code, with the equivalence spec and both incremental e2e files run against it:

  | Change | Failing tests |
  | --- | --- |
  | `validateChange` does not fall back for shapes that read without bound | "validates a change in full when the shapes read without bound" (spec) and "validates a write in full when the shapes read without bound" (e2e) |
  | `shapeFingerprint` returns a constant | "validates with the shapes that another instance changed", "validates a data write after a failed shape write with the stored shapes" (e2e) |
  | `isShapeChange` does not count `rdfs:subClassOf` | "validates a planned rdfs:subClassOf in full", "recognizes the changes that touch the shapes" (spec), "validates a dry run that adds rdfs:subClassOf in full" (e2e) |
  | `analyzeShapes` reads only the first step of a sequence path | the random cases, both sequence cases, three uniqueness-idiom cases (spec) |
  | `analyzeShapes` drops the empty branch of `sh:zeroOrOnePath` | "agrees for a nested sh:zeroOrOnePath when the class of a value node before the optional step changes" (spec) |
  | `keepShapes` keeps the shapes of every full validation, a dry run's included | "keeps the stored shapes after a dry run that removes a constraint" (e2e) |
  | `validatePlannedFully` keeps the deleted triples | "validates a dry run with a deletion in full when the shapes read without bound" (spec) |
  | `shapeFingerprint` leaves out the structure predicates | "validates with the shapes after another instance adds a subclass" (e2e) |
  | `shapeFingerprint` looks only at predicates, not objects | "validates with the shapes after another instance adds a class typed as a node shape" (e2e) |

## Remarks

- The read-pattern tests that call `affectedFocusNodes` directly stay; they check which nodes a change affects, which the service does not report.
- **Own review:** one reviewer for the tests as guards and the documentation, and each finding then checked by a separate refuter. Confirmed and fixed:
  - three mutations of the code these tests guard survived the suite: the shapes kept after a dry run, the deleted triples of a dry run that falls back, and the structure triples of the fingerprint. They now have the cases above;
  - the AGENTS.md row named no known gap;
  - `MemoryDataset` had an unused `readByIds`;
  - a stray word in the documentation.

  One finding was refuted: nothing claims that template S13 guards the empty branch of `sh:zeroOrOnePath`; the dedicated case does.
