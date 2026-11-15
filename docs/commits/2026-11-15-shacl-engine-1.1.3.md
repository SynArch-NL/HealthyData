# shacl-engine 1.1.3

## Summary

Issue [#91](https://github.com/SynArch-NL/HealthyData/issues/91). `shacl-engine` 1.1.3 corrects three things that HD's worker allows:

- **`sh:not` with more than one value.** 1.1.2 crashed on it ("Cannot read properties of null"), so every write validated against such a shape answered 503 `ValidationEngineFailure`. 1.1.3 applies each value.
- **`sh:qualifiedValueShapesDisjoint`.** A value that conforms to any sibling shape is no longer counted, as SHACL 4.7.3 says. 1.1.2 left out only a value that conformed to all of them.
- **A qualified value shape below a value node.** It now applies to the qualified values themselves. 1.1.2 applied its constraints to the value node of the enclosing context.

The read analysis of incremental validation followed the old behaviour of the third point. With 1.1.3 it would read at the wrong node and could miss a violation. A qualified value shape now reads at its own values, like every other nested shape, which makes the separate "inherited value node" of the analysis superfluous.

`@rdfjs/data-model` 2.1.2 and `@rdfjs/dataset` 2.0.3 add the base direction of language-tagged literals (RDF 1.2), which HD does not use. `rdf-validation` stays at 0.1.1 ([#89](https://github.com/SynArch-NL/HealthyData/issues/89)).

## Changes included

- **`package.json`, `package-lock.json`:** `shacl-engine` 1.1.3, `@rdfjs/data-model` 2.1.2 and `@rdfjs/dataset` 2.0.3, exact as before. Only these three packages change.
- **`src/validation/shacl/core-read-patterns.ts`:** `collect` drops the `inherited` parameter; a qualified value shape is collected at the values of its property shape, once per level.
- **`src/validation/shacl/core-validation.service.ts`:** `/validation/capabilities` reports `engineVersion` 1.1.3.
- **`tests/validation/core-validation.spec.ts`:**
  - a shape with two values of `sh:not`;
  - three sibling qualified value shapes with `sh:qualifiedValueShapesDisjoint`, where a value that conforms to one sibling but not the other is not counted;
  - the reported engine version equals the installed `shacl-engine`.
- **`tests/validation/incremental-equivalence.spec.ts`:**
  - the seven cases of a qualified value shape below a value node now change the qualified values, where 1.1.3 applies the shape;
  - two values of `sh:not` give the same errors in both modes;
  - disjoint qualified value shapes validate in full.
- **`docs/architecture/incremental-validation.md`, `README.md`:** the engine version and how a qualified value shape is applied.

## Verification

- **Install, build and tests:** `npm ci` (npm 10 on Node 22), `npm run typecheck`, `npm run build` and the full suite against a temporary PostgreSQL 16 pass: 55 files, 503 tests. `rdf-validation` stays at 0.1.1 in the lockfile.
- **Against `shacl-engine` 1.1.2,** installed temporarily without saving: both tests for two values of `sh:not` fail with "Cannot read properties of null (reading 'validate')", and the disjoint test fails because the value is counted.
- **With 1.1.3 but the old read for qualified value shapes** (a mutation that reads at the enclosing node): nine equivalence tests fail, the random one among them.
- **The diff of `shacl-engine` 1.1.2 → 1.1.3** touches only `lib/async.js`, `lib/validations/logical.js` and `lib/validations/shape.js`; its dependencies do not change. `lib/validations/type.js` and `lib/Context.js`, which the fallback of #89 would rely on, are unchanged.
- **The shapes of OneDB-Scheduler, WebArchi and OneHealth** use neither `sh:not` nor `sh:qualifiedValueShape`, so their validation results do not change.

## Remarks

- For other consumers the results can change, as SHACL requires:
  - a shape with several values of `sh:not` now validates instead of failing with 503;
  - disjoint qualified counts leave out values that conform to any sibling;
  - a qualified value shape below a value node checks the qualified values.
