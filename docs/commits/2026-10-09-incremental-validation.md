# Incremental SHACL validation

## Summary

With `SHACL_INCREMENTAL_VALIDATION=true` a write no longer validates the complete dataset. It validates the focus nodes whose verdict the write can change, together with everything their validation reads. It is off by default, so existing consumers notice nothing. The design is in `docs/architecture/incremental-validation.md`.

In short:

- **Read patterns:** the shapes determine what validating a focus node can read. These are path steps followed by a predicate that is read: `sh:class` reads the type, nested shapes their own patterns, `sh:targetObjectsOf` the incoming triples.
- **Affected focus nodes:** the subjects of the changed triples, plus the nodes a pattern reaches when you walk it back from a changed triple.
- **Subgraph:** their triples and what their patterns reach. The worker validates it against the known shapes, per shape only the affected targets, with all the results that follow from them.
- **Fallback to full:** for unknown or changed shapes, for a write that touches shapes, lists or `rdfs:subClassOf`, and for shapes with unbounded paths. Whether the shapes have changed shows from a fingerprint in the database (the count and highest ID of the shape triples).

## Changes included

- `src/validation/shacl/core-read-patterns.ts` (new): `analyzeShapes` and `isShapeChange`.
- `src/validation/shacl/core-incremental.ts` (new):
  - `affectedFocusNodes`, `focusSubgraph`;
  - `plannedReader`, for the dataset after a planned change (dry run);
  - the `GraphReader` interface.
- `src/validation/shacl/core-dataset.ts`:
  - `readByIds`, `reader(executor)` (triples per subject and per object) and `shapeFingerprint`;
  - the conversion of rows to terms, with the RDF annotations, is shared with `read()`, so targeted and full reads return the same triples;
  - without stored annotations, targeted reads skip the per-triple lookup.
- `src/validation/shacl/core-validation.service.ts`:
  - `assertWritten` (after a write, within the transaction) and `validatePlanned` (dry run);
  - a cache of the shapes with their fingerprint, filled by every full validation, including the audit;
  - `capabilities()` reports `incrementalValidation`.
- `src/validation/shacl/core-worker-source.ts`: with focus nodes, the worker validates only the affected targets per shape.
- `src/infrastructure/onedb-triples/triple.service.ts`: the transaction, the all-or-nothing batch and the single create (including best-effort items) use `assertWritten` and `validatePlanned`.
  - With incremental validation a transaction reads only the triples to be deleted and the graphs of the affected subjects, also for the state hash, and not the whole dataset.
  - The state hash stays the same as without incremental validation.
- `src/validation/env.schema.ts`, `.env.example`, `README.md`: the new setting.
- `docs/architecture/incremental-validation.md` (new): the design, the evidence and the measurements.
- Tests:
  - `tests/validation/incremental-equivalence.spec.ts` (new):
    - 3,000 random cases, with one to three of seventeen shape templates (including a subclass), a valid dataset and a random change; the incremental validation (written and planned) must give exactly the same errors as the full one;
    - a fallback for unbounded paths;
    - a label change that does not propagate.
  - `tests/core-incremental.e2e-spec.ts` (new), against PostgreSQL:
    - the flag in `capabilities`;
    - an indirect effect: a removed `rdf:type` makes a referrer invalid;
    - a regular change without a full read;
    - the fallback for a new shape that existing data violates;
    - the transaction contract (409, 400 with rollback);
    - the RDF annotations: a literal that looks like an IRI stays a literal in targeted reads. The test fails if the annotations are not applied.
  - `tests/onedb-triples/triple.service.spec.ts`: the core validator in the unit tests is now a real `CoreValidationService` with a fake dataset.

## Verification

- `npm run typecheck` and `npm run build`.
- `npx vitest run tests` against a temporary PostgreSQL 16: 27 test files, 204 tests passed.
- **The equivalence test catches errors in the engine.** Eleven variants with a deliberate error were tried: in the analysis (`sh:node`, `sh:not`, `sh:or`, `sh:qualifiedValueShape`, `sh:property`, sequence and alternative paths, the own triples) and in the engine (inverse reads in the subgraph, the direction of the anchor, the nodes reached). Every variant made the test fail.
- **The test itself found an error in the first design.** Results of nested shapes on value nodes name the value node as `focusNode`. Filtering on affected nodes afterwards lost those results; that is why the worker now validates only the affected targets per shape.
- **Comparison on a copy of 147,201 triples** (WebArchi models), `main` `e2fc7be` against this branch with the setting on, both as a build:

  | Operation | `main` | incremental |
  | --- | ---: | ---: |
  | small change, dry run + commit (warm shapes) | 20–24 s | 0.23 s |
  | batch of 7,082 triples | 9.5 s | 2.9 s |
  | deleting 7,082 triples, dry run + commit | 16 s | 2.4 s |

  The first write after startup validates in full to learn the shapes (8.4 s).

## Remarks

- **Assumption:** incremental validation assumes that the stored dataset conforms. SQL writes outside the API can break that. A write is then judged only on what it touches; `POST /validation/dataset` keeps validating in full.
- **`appliedShapeIds`** of an incrementally validated write names the shapes that apply to the affected nodes.
- **Multiple instances:** when several HealthyData instances run on one database, each instance notices a shape change by another one from the fingerprint.
