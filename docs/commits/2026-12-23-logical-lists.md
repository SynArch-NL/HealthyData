# Each list of sh:and, sh:or and sh:xone is a constraint of its own

## Summary

Issue [#301](https://github.com/SynArch-NL/HealthyData/issues/301). A shape may have several values of `sh:and`, `sh:or` and `sh:xone`, and in SHACL Core each value, a list of shapes, is a constraint of its own (§2.1.1). shacl-engine 1.1.3 joins the members of all lists of one parameter on a shape into one list (`lib/validations/logical.js`), and HD validated them that way, in full and in incremental validation:

- `ex:S sh:or ([sh:class ex:A] [sh:class ex:B]); sh:or ([sh:class ex:C] [sh:class ex:D])` accepted `ex:x a ex:A`, which conforms to no member of the second list;
- the same with `sh:xone` refused `ex:x a ex:A, ex:C`, which conforms to exactly one member of each list;
- `sh:and ([sh:class ex:A]); sh:and ([sh:class ex:C])` gave one result for `ex:x a ex:B`, where SHACL Core gives one for each list.

The owner chose that HD validates each list itself, as SHACL Core has it, and does not refuse a second list. The worker now runs its own checks of the three parameters in place of the engine's, as it does since #78 for `sh:hasValue` and the pair constraints. They are the engine's checks of one list, run once for each list of the parameter, in the order of the values: the same components, values, nested results and order, and, like the engine's, only the `generic` entry. So a shape with one list gets the engine's report, field by field, and a shape with several lists the report of the same shape split into one shape for each list, apart from the source shape.

Of `sh:or` the checks take the engine's branch for details, which the worker always asks for: every member is validated and its results are in the result. Without details the engine stops at the first member that conforms and keeps no nested results; the worker never runs that way. The lists of one parameter are validated one after the other; the members of one list at the same time, as the engine does.

The read analysis of incremental validation already reads every list of a parameter (`listMembersOf` in `core-read-patterns.ts` walks each value), so it is unchanged. New cases in `incremental-equivalence.spec.ts` show that a change of what the second list reads gives the same errors in both modes. Those of `sh:or` and `sh:xone` fail when the analysis reads only the first list; that of `sh:and` changes what the first list reads as well, so that each list has a result, and passes either way.

A dataset that holds a shape with several lists of one of these parameters is judged anew by the next validated write: the engine's verdicts there were wrong both ways, so a dataset that was accepted can be refused, or one that was refused accepted. `POST /validation/dataset` shows it.

## Changes included

- `src/validation/shacl/worker/validate.ts`: `EACH_LIST_CONSTRAINTS`, the checks of `sh:and`, `sh:or` and `sh:xone`, which `eachList` compiles once for each list of the parameter on a shape, and which the validator gets through its `validations` option beside the checks of #78.
- `src/validation/shacl/worker/engine.ts`: what the checks read of the engine, typed: the validator's `shape`, a shape's `validator` and `validate`, the context that the engine gives these checks (`LogicalContext`), the report that a validation of a shape gives back (`ReportContext`, `EngineReport`), the constraint they make up (`LogicalConstraint`), and the iterator of a pointer, which gives a pointer for each of its paths. A member of a list is a pointer at one node (`list()` yields `NodePtr`).
- `tests/validation/logical-lists.spec.ts` (new):
  - the three reproductions of the issue, through `CoreValidationService`;
  - with one list of each parameter, on node shapes and property shapes, with an empty list, a member twice, nested logical constraints, a warning of a member and a severity or a message of the shape, HD's checks give the engine's results, field by field, nested results included, and in its order; also on 300 random shapes and data;
  - with two or more lists, also of several parameters, an empty list and the same list twice, they give the engine's results for the shape split into one shape for each list, apart from the shape; also on 300 random shapes and data, of which the engine alone gets more than a quarter wrong;
  - through the validation worker, two lists are judged as one shape for each list;
  - the engine itself still joins the lists of each parameter, so that an update that fixes it shows.
- `tests/validation/incremental-equivalence.spec.ts`: two lists of each parameter, with a change of what the second list reads, give the same errors in incremental and full validation.
- `tests/validation/engine-fields.spec.ts`: the new fields on the engine's own objects, a check of the context, the shapes of a list and their reports, and the iterator of every pointer that the test checks (the tables may now hold a symbol).
- `docs/architecture/adr-0006-deviations-from-shacl-core.md` and its row in `docs/architecture/README.md`: amended for HD's own validation of each list, with its consequence for a stored shape and the refusal of a second list as an option not chosen.
- `docs/api/api-layer.md`, "Storing shapes": several values of `sh:and`, `sh:or` and `sh:xone` are each a constraint of their own, which HD validates itself.

## Verification

- Reproduced on `main` at `130ce51` through `CoreValidationService`: the three shapes of the issue gave `valid: true`, an `XoneViolation`, and one `AndViolation`.
- HD's checks follow `lib/validations/logical.js` of the installed shacl-engine 1.1.3.
- Without the change, as on `main`: the three reproductions fail with the results above, and so do 50 of the 67 tests of several lists against the split shapes, at the engine and through the worker. The 17 others have data on which the joined list gives the same results: a node that conforms to the whole first list of `sh:and` or to a member of each list of `sh:or`, and an empty list of `sh:and`. The three incremental cases fail too: the joined lists judge the stored data or the change wrongly. With the checks in `EACH_LIST_CONSTRAINTS` but not registered in the worker, 25 of the 33 tests through the worker and the three incremental cases fail.
- With the read analysis reading only the first list of a parameter, the incremental cases of `sh:or` and `sh:xone` fail.
- Mutations of the checks, each rejected by `tests/validation/logical-lists.spec.ts`: validating only the first or only the last list; joining the lists again; `sh:or` without its nested results; `sh:xone` conforming with one member or more; the result without its value; the component of `sh:or` for `sh:and`; the members validated at the focus node instead of the value. Leaving out the results of the members that conform changes nothing, as a report that conforms holds no results without the debug option.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass.
- `npm test` against a disposable PostgreSQL 16: 2,404 tests in 129 files pass.
- `npm run check:mutations`: 16 of 16 mutations are rejected.
- **The independent review:** two reviewers (correctness, edge cases and security; tests and documentation). I checked each finding against the code.
  - **One P3, fixed:** the Summary said that each new incremental case fails when the analysis reads only the first list; that of `sh:and` does not.
  - **No other finding in the change.** A differential probe of 600 random seeds found no difference from the engine for one list, nor from one shape per list for several lists.
  - **Seen and left, P3:**
    - no test pins the order of the lists, which a report cannot show;
    - outside the change, `incremental-validation.md` does not name these cases;
    - outside the change, a long list of blank-node members keeps a path per member, as the engine does.

## Remarks

- HD's checks end when the engine validates each list of these parameters as a constraint of its own; the test that pins the engine's own reading then fails.
- An empty list is `rdf:nil`, so a shape that names it twice for one parameter has one value, not two.
