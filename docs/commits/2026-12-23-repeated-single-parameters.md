# Each value of sh:hasValue and the pair constraints is a constraint of its own, and a second sh:in or sh:languageIn is refused

## Summary

Issue [#78](https://github.com/SynArch-NL/HealthyData/issues/78). shacl-engine 1.1.3 reads one value of `sh:hasValue`, `sh:in`, `sh:languageIn`, `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals` in a shape. A shape with two values passed the worker's check of the shapes, after which the engine failed or judged wrongly:

- On `sh:hasValue` it reads `.term` of a pointer to two terms, which is `undefined`, and fails with a `TypeError`; on `sh:in` and `sh:languageIn`, HD's own checks of them (`members()` in `validate.ts`, #220) call `.list()` on such a pointer, as the engine's would. The client got `503 ValidationEngineFailure`, which says nothing about the shapes.
- On `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals` it compared with the values of every predicate of the focus node. That gave wrong verdicts both ways: `sh:disjoint ex:q, ex:r` refused every value, as the value is a value of the path's own predicate, and `sh:equals ex:q, ex:r` let `ex:p ex:a, ex:b` with `ex:q ex:a` and `ex:r ex:a` conform.

SHACL Core allows `sh:in` (§4.8.3) and `sh:languageIn` (§4.4.4) at most once in a shape, so a second value makes the shapes graph ill-formed, and §3.4.2 asks for a failure. They join the parameters that the check already allowed once, and a second value is refused with `400 InvalidShapesGraph` and the message `Multiple SHACL parameter values for <parameter>`.

The other five may have several values: by §2.1.1 each value is a constraint of its own, a conjunction. They now work as SHACL Core has them, where the engine fails. The worker evaluates each value itself, in place of the engine, as it already does for `sh:pattern`, `sh:in` and `sh:languageIn`. Its checks are those of the engine (`lib/validations/other.js` and `pair.js` of the pinned shacl-engine), run once for each value with that value in the results. So a shape with one value gets the engine's report: the same components, arguments, messages, values, paths and order. A shape with several values gets the report of the same shape split into one shape for each value, apart from the source shape.

Two values of `sh:not` stay accepted. The issue asks for a `400` there, but that was found on shacl-engine 1.1.2, which crashed on them (ADR 0004 records it). Since 1.1.3 the engine compiles one constraint for each value of `sh:not`, as SHACL Core has it: a node that has either shape violates, once for each shape it has. Refusing them would refuse a valid shapes graph that HD validates correctly, so a test pins the conjunction instead, and an update of the engine that breaks it fails that test.

The issue's Scope asks for every parameter that the engine reads as a single value. Each with two values on shacl-engine 1.1.3, without HD's checks:

| Parameter | The engine with two values | In HD |
| --- | --- | --- |
| `sh:hasValue` | `TypeError` | each value evaluated (new) |
| `sh:equals`, `sh:disjoint`, `sh:lessThan`, `sh:lessThanOrEquals` | wrong verdict | each value evaluated (new) |
| `sh:in`, `sh:languageIn` | `TypeError` | refused (new) |
| `sh:not`, `sh:class`, `sh:node`, `sh:property`, the targets, `sh:message` | a conjunction, as SHACL Core has it | accepted |
| `sh:datatype`, `sh:nodeKind`, `sh:uniqueLang`, `sh:closed`, `sh:qualifiedValueShape`, `sh:path` | `TypeError` | refused already |
| `sh:minCount`, `sh:maxCount`, the range parameters, `sh:minLength`, `sh:maxLength`, `sh:pattern`, `sh:flags`, `sh:qualifiedMinCount`, `sh:qualifiedMaxCount`, `sh:ignoredProperties`, `sh:severity`, `sh:deactivated` | wrong verdict, or one value dropped | refused already |

Several lists of `sh:and`, `sh:or` or `sh:xone` are left to [#301](https://github.com/SynArch-NL/HealthyData/issues/301).

## Changes included

- `src/validation/shacl/worker/validate.ts`: the checks of `sh:hasValue`, `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals` (`EACH_VALUE_CONSTRAINTS`), which the validator gets through its `validations` option. `eachValue` compiles the engine's check once for each value of the parameter, and runs them in the engine's three ways in: at the focus node of a node shape, with all values of a property shape, and at each value.
- `src/validation/shacl/worker/engine.ts`: the contexts that the engine gives those ways in, typed by what the checks read (`FocusContext`, `NodeOrValueContext`, `PropertyValuesContext`), the constraint they make up (`EachValueConstraint`), and the engine's comparison of two terms (`compareTerms`, from `lib/compareTerms.js`, which `untyped-modules.d.ts` declares).
- `src/validation/shacl/worker/shapes.ts`: `sh:in` and `sh:languageIn` join the parameters that a shape has at most once (`SINGLE_VALUED`).
- `tests/validation/each-value-constraints.spec.ts` (new): for each of the five, on node shapes and property shapes where it applies,
  - with one value, the results of HD's checks are those of the engine's, field by field and in order;
  - with two values, they are the engine's results for the shape split into two shapes, apart from the shape, with data where neither value, one or both are violated;
  - through the validation worker, two values give the report of the split shape, apart from the shape;
  - the engine itself still fails or judges wrongly with two values, so that an update that fixes it shows.
  - with values of `sh:equals` that differ only in datatype or language, one value gives the engine's results;
  - one value of each, in a shape that two branches of `sh:or` or `sh:xone` share, gives the logical constraint's violation.
- `tests/validation/core-validation.spec.ts`: a new `describe` that refuses two values of `sh:in` and `sh:languageIn` on a node shape and on a property shape, with the message, accepts one value of each, and pins two values of `sh:not` as a conjunction, for a node with neither, either and both shapes.
- `tests/validation/incremental-equivalence.spec.ts`: two values of each of the five, with a change of what the second value reads, give the same errors in incremental and full validation.
- `tests/validation/engine-fields.spec.ts`: the fields of the new contexts on the engine's own objects, and `compareTerms`.
- `tests/source-rules.spec.ts`: the validation process loads `shacl-engine/lib/compareTerms.js`.
- `docs/api/api-layer.md`, "Storing shapes": a value of `sh:in` that is not a list is refused; a shape has at most one value of `sh:in` and `sh:languageIn`; several values of the five are each a constraint, which HD evaluates itself.
- `docs/architecture/adr-0006-deviations-from-shacl-core.md` and its row in `docs/architecture/README.md`: amended for HD's own evaluation of each value of the five, with its consequence for a stored shape and the refusal as an option not chosen.

## Verification

- Reproduced on `main` at `e1ada07` through `CoreValidationService`: two values of `sh:hasValue` (on a node shape and a property shape), `sh:in` and `sh:languageIn` answered `503 ValidationEngineFailure`; two values of `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals` gave a verdict that differs from the conjunction; two values of `sh:not` gave the conjunction. The table above comes from a script on shacl-engine 1.1.3 alone, which validates each parameter with two values against data where the conjunction's verdict is known.
- HD's checks follow `lib/validations/other.js` and `pair.js` of the installed shacl-engine 1.1.3.
- Without the change, as on `main`, where the worker does not register the five checks: the 26 tests of two values through the worker fail, with a `503` for `sh:hasValue` and a wrong report for the others, and so do the 7 incremental cases, whose audit or change is judged wrongly. With the list of the checks empty, the 26 tests of two values against the engine's results fail as well. Without `sh:in` and `sh:languageIn` among the single-valued parameters, the four refusal tests get `503 ValidationEngineFailure`. The tests of one value compare HD's checks with the engine's; the mutations below show what they catch.
- Mutations of the checks, each rejected by `tests/validation/each-value-constraints.spec.ts`: compiling only the first value, only the last value, or the first value for each; a wrong message of `sh:hasValue` on a node shape and on a property shape, of `sh:disjoint` and of `sh:lessThanOrEquals`; a wrong component of `sh:hasValue`, `sh:equals` and `sh:lessThan`; `sh:disjoint` without the value; `sh:equals` on a node shape with the focus node as value; the differences of `sh:equals` on a property shape in the other order; `sh:lessThanOrEquals` failing on equal values; a wrong argument name for the comparisons; a comparison of terms that leaves out the datatype or the language of a literal.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass.
- `npm test` against a disposable PostgreSQL 16, after the merge of `main` and the fix of the last review: 2,267 tests in 125 files pass.
- `npm run check:mutations`: 16 of 16 mutations are rejected.
- The own review of the first version, which refused a second value of the five: two reviewers (correctness, edge cases and security; tests and documentation), then a check of each finding. No security finding. Its outcome: the worker now evaluates each value instead of refusing it, so the two P2 findings about the deviation from SHACL Core and the issue's Scope fall away. The P3 findings are fixed: the sentence about a repeated `sh:in` in `docs/api/api-layer.md`, the tests on node shapes, and a test of the split shape. The message of a second value of a single-valued parameter names the parameter but not the shape, as on `main`.
- `main` was merged in after #264. `docs/api/api-layer.md` conflicted in the item about RDF lists, which #264 changed for a list that ends in a literal and this change for a value of `sh:in` that is not a list. The resolution keeps both: the list ends in the IRI `rdf:nil`, and a list that ends in a literal and a value of `sh:in` that is not a list are refused. The full check ran again after the merge.
- The own review of this version, the last: two reviewers (correctness, edge cases and security; tests and documentation), then a check of each finding. No security finding.
  - **One P1, fixed.** `eachValue` defined all three entries of a constraint, also where the engine's check has one, as `sh:disjoint` has only `generic`. The engine awaits each entry there is, so the entries added an await before the check recorded its result. A shape that two branches of `sh:or` or `sh:xone` share then gave its results to the second branch before it had them (#102): `ex:S sh:or (ex:B1 ex:B2)`, with both branches `sh:node ex:X` and `ex:X sh:disjoint ex:q`, accepted a node that `main` refused. `eachValue` now defines only the entries that the checks of the values define. A test for each of the five parameters, in `sh:or` and in `sh:xone`, fails with three entries for the two cases of `sh:disjoint`.
  - **Three P3s, fixed:**
    - a test of `sh:equals` with values that differ only in datatype or language, which fails when the terms are keyed by their values;
    - the end of the new checks in the closing sentence of ADR 0006;
    - the `.list()` above, which is HD's own check.
  - **Seen and left:** the engine's comparison of terms, which the checks keep so that one value gives the engine's report. `sh:lessThan` compares strings with `localeCompare`, not by code point; a literal with a language is compared with one without; `sh:equals` on a node shape gives one result where SHACL Core gives one per difference, with the same verdict.
  - **Also seen:** two results with the same sort key may come in either order, as on `main` with several values of `sh:node` or `sh:not`.

## Remarks

- A dataset that already holds a shape with two values of `sh:equals`, `sh:disjoint`, `sh:lessThan` or `sh:lessThanOrEquals` was validated with wrong verdicts. The next validated write judges it as SHACL Core does, so it can be refused where it was accepted, or the other way round; `POST /validation/dataset` shows it. One with two values of `sh:hasValue` answered `503` to every validated write and is now validated; one with two values of `sh:in` or `sh:languageIn` answered `503` and now `400`, until a write with `shapes:write` removes the extra value.
- HD's checks end when the engine evaluates each value as a constraint of its own, as it does for `sh:not`; the test that pins the engine's own reading then fails.
