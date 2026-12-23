# A second value of a parameter that the engine reads as one value is refused as an invalid shapes graph

## Summary

Issue [#78](https://github.com/SynArch-NL/HealthyData/issues/78). A shape with two values of `sh:hasValue`, `sh:in` or `sh:languageIn` passed the worker's check of the shapes, after which shacl-engine 1.1.3 failed with a `TypeError`: on `sh:hasValue` it reads `.term` of a pointer to two terms, which is `undefined`, and on `sh:in` and `sh:languageIn` it calls `.list()` on such a pointer, as HD's own checks of the two lists do. The client got `503 ValidationEngineFailure`, which says nothing about the shapes. The check now refuses them with `400 InvalidShapesGraph`, naming the parameter.

SHACL Core allows `sh:in` (§4.8.3) and `sh:languageIn` (§4.4.4) at most once in a shape, so a second value makes the shapes graph ill-formed, and §3.4.2 asks for a failure: they join the parameters that the check already allowed once, with the message `Multiple SHACL parameter values for <parameter>`.

`sh:hasValue` has no such rule: by §2.1.1 each value is a constraint of its own, a conjunction. The engine cannot evaluate two values, so HD refuses them as a deviation from SHACL Core. The issue's Scope asks for every parameter that the engine reads as a single value, and `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals` are such parameters too: the engine reads `.term` of each, and with two values compares with the values of every predicate of the focus node. On 1.1.3 that gave wrong verdicts both ways: `sh:disjoint ex:q, ex:r` refused every value, as the value is a value of the path's own predicate, and `sh:equals ex:q, ex:r` let `ex:p ex:a, ex:b` with `ex:q ex:a` and `ex:r ex:a` conform. SHACL Core allows several values of these as well, so they are refused in the same way, with the message `Unsupported SHACL construct: more than one value of <parameter> in a shape, which the engine reads as one value`. `GET /validation/capabilities` lists the five under `unsupported`.

Two values of `sh:not` stay accepted. The issue asks for a `400` there too, but that was found on shacl-engine 1.1.2, which crashed on them (ADR 0004 records it). Since 1.1.3 the engine compiles one constraint for each value of `sh:not`, as SHACL Core has it: a node that has either shape violates, once for each shape it has. Refusing them would refuse a valid shapes graph that HD validates correctly, so a test pins the conjunction instead, and an update of the engine that breaks it fails that test.

The other parameters, each with two values on shacl-engine 1.1.3 without HD's check:

| Parameter | The engine with two values | In HD |
| --- | --- | --- |
| `sh:hasValue` | `TypeError` | refused (new) |
| `sh:in`, `sh:languageIn` | `TypeError` | refused (new) |
| `sh:equals`, `sh:disjoint`, `sh:lessThan`, `sh:lessThanOrEquals` | wrong verdict | refused (new) |
| `sh:not`, `sh:class`, `sh:node`, `sh:property`, the targets, `sh:message` | a conjunction, as SHACL Core has it | accepted |
| `sh:datatype`, `sh:nodeKind`, `sh:uniqueLang`, `sh:closed`, `sh:qualifiedValueShape`, `sh:path` | `TypeError` | refused already |
| `sh:minCount`, `sh:maxCount`, the range parameters, `sh:minLength`, `sh:maxLength`, `sh:pattern`, `sh:flags`, `sh:qualifiedMinCount`, `sh:qualifiedMaxCount`, `sh:ignoredProperties`, `sh:severity`, `sh:deactivated` | wrong verdict, or one value dropped | refused already |

Several lists of `sh:and`, `sh:or` or `sh:xone` are left to [#301](https://github.com/SynArch-NL/HealthyData/issues/301).

## Changes included

- `src/validation/shacl/worker/shapes.ts`: `sh:in` and `sh:languageIn` join the parameters that a shape has at most once (`SINGLE_VALUED`); `ENGINE_SINGLE_VALUED` holds `sh:hasValue`, `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals`, and a second value of one of them is refused with its own message.
- `src/validation/shacl/shacl-constructs.ts`: the five refusals in `refused`, which `GET /validation/capabilities` lists under `unsupported`.
- `tests/validation/core-validation.spec.ts`: a new `describe` that refuses two values of each of the seven parameters, on a node shape and a property shape for `sh:in` and `sh:hasValue`, with the message; accepts one value of each; and pins two values of `sh:not` as a conjunction, for a node with neither, either and both shapes.
- `tests/validation/shacl-core-deviations.spec.ts`: the five entries of the capabilities.
- `tests/validation/shape-refusals.spec.ts`: its header names where the new refusals are tested.
- `docs/api/api-layer.md`, "Storing shapes": which parameters a shape has at most once, the refusals that deviate from SHACL Core and how to write such a shape instead, and that several values of `sh:class`, `sh:node`, `sh:not` and `sh:property` are each a constraint.

## Verification

- Reproduced on `main` at `e1ada07` through `CoreValidationService`: two values of `sh:hasValue` (on a node shape and a property shape), `sh:in` and `sh:languageIn` answered `503 ValidationEngineFailure`; two values of `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals` gave a verdict that differs from the conjunction; two values of `sh:not` gave the conjunction.
- The table above comes from a script on shacl-engine 1.1.3 alone, which validates each parameter with two values against data where the conjunction's verdict is known.
- Without the change, the nine refusal tests fail: five with `503 ValidationEngineFailure`, four with a verdict instead of a refusal. A check that refuses one value of the five parameters fails the five tests of one value; adding `sh:not` to the refused parameters fails the four tests of `sh:not`; a `sh:not` that validates only its first value, given to the engine in place of its own, fails two of them; leaving a refusal out of `refused` fails the test of the capabilities.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass.
- `npm test` against a disposable PostgreSQL 16: 2,180 tests in 124 files pass.
- `npm run check:mutations`: 16 of 16 mutations are rejected.
- The independent review follows on the pull request.

## Remarks

- A dataset that already holds a shape with two values of `sh:equals`, `sh:disjoint`, `sh:lessThan` or `sh:lessThanOrEquals` was validated, with wrong verdicts; it now answers `400` to every validated write until a write with `shapes:write` removes the extra values. With two values of `sh:hasValue`, `sh:in` or `sh:languageIn` it answered `503` to every write before.
- The refusals of `sh:hasValue`, `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals` end when the engine evaluates each value as a constraint of its own, as it does for `sh:not`. A shape that needs several values gives each a shape of its own, such as a property shape of its own on the same path.
