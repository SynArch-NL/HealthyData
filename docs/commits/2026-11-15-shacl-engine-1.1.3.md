# shacl-engine 1.1.3

## Summary

Issue [#91](https://github.com/SynArch-NL/HealthyData/issues/91). `shacl-engine` 1.1.3 corrects three constructs; HD's worker now refuses the second while it is `true` (see there):

- **`sh:not` with more than one value.** 1.1.2 crashed on it ("Cannot read properties of null"), so every write validated against such a shape answered 503 `ValidationEngineFailure`. 1.1.3 applies each value.
- **`sh:qualifiedValueShapesDisjoint`.** A value that conforms to any sibling shape is no longer counted, as SHACL 4.7.3 says. 1.1.2 left out only a value that conformed to all of them. The engine's result cache can still make a sibling look conforming, which 1.1.3 widens into a count that leaves out a value it should count, so a violation passes ([#102](https://github.com/SynArch-NL/HealthyData/issues/102)). The worker therefore refuses `sh:qualifiedValueShapesDisjoint true` until that is fixed.
- **A qualified value shape below a value node.** It now applies to the qualified values themselves. 1.1.2 applied its constraints to the value node of the enclosing context.

The read analysis of incremental validation followed the old behaviour of the third point. With 1.1.3 it would read at the wrong node and could miss a violation. A qualified value shape now reads at its own values, like every other nested shape, which makes the separate "inherited value node" of the analysis superfluous.

`@rdfjs/data-model` 2.1.2 keeps the base direction of a language-tagged literal (RDF 1.2) when it copies a term, and `@rdfjs/dataset` 2.0.3 tells such literals apart by it; HD's worker makes no literals with a direction. `rdf-validation` stays at 0.1.1 ([#89](https://github.com/SynArch-NL/HealthyData/issues/89)).

## Changes included

- **`package.json`, `package-lock.json`:** `shacl-engine` 1.1.3, `@rdfjs/data-model` 2.1.2 and `@rdfjs/dataset` 2.0.3, exact as before. Only these three packages change.
- **`src/validation/shacl/core-read-patterns.ts`:** `collect` drops the `inherited` parameter; a qualified value shape is collected at the values of its property shape, once per level.
- **`src/validation/shacl/core-worker-source.ts`:** `checkShapes` refuses `sh:qualifiedValueShapesDisjoint true` (`InvalidShapesGraph`, 400); `false` is accepted as before.
- **`src/validation/shacl/core-validation.service.ts`:** `/validation/capabilities` reports `engineVersion` 1.1.3 and lists `sh:qualifiedValueShapesDisjoint true` as unsupported.
- **`tests/validation/core-validation.spec.ts`:**
  - a shape with two values of `sh:not`;
  - three disjoint sibling qualified value shapes on which the engine's cache would let a violation pass: refused while disjoint, and the violation reported without disjointness;
  - the reported engine version equals the installed `shacl-engine`.
- **`tests/validation/incremental-equivalence.spec.ts`:**
  - the eight cases of a qualified value shape below a value node now put their data at the qualified values, where 1.1.3 applies the shape, and seven of them change it there;
  - a change below either of two values of `sh:not` gives the same errors in both modes; each value reads a predicate of its own;
  - disjoint qualified value shapes validate in full.
- **`docs/architecture/incremental-validation.md`, `README.md`:** the engine version, how a qualified value shape is applied, and the refused construct.
- **`docs/architecture/adr-0004-refuse-disjoint-qualified-value-shapes.md`** and its row in `docs/architecture/README.md`: the decision to refuse the construct.

## Verification

- **Install, build and tests:** `npm ci` (npm 10 on Node 22), `npm run typecheck`, `npm run build` and the full suite against a temporary PostgreSQL 16 pass: 55 files, 504 tests. `rdf-validation` stays at 0.1.1 in the lockfile.
- **Against `shacl-engine` 1.1.2,** installed temporarily without saving: both tests for two values of `sh:not` fail with "Cannot read properties of null (reading 'validate')", and a disjoint count with three siblings, where a value conforms to one sibling but not the other, counts that value.
- **Without the refusal,** the disjoint test's shapes and data validate as `valid: true` on 1.1.3, although SHACL gives a violation of `ex:P1`.
- **With 1.1.3 and `main`'s analysis:** the eight cases of a qualified value shape below a value node fail. The random equivalence test does not catch it; a cruder mutation that collects qualified shapes at the enclosing node also fails the random test.
- **Each value of `sh:not` is tested:** an analysis that follows only the first, or only the second, value fails one of the two cases.
- **The diff of `shacl-engine` 1.1.2 → 1.1.3:** its runtime code changes only in `lib/async.js`, `lib/validations/logical.js` and `lib/validations/shape.js`, and its dependencies do not change; the rest is its version, development dependencies, CI and test assets. `lib/validations/type.js` and `lib/Context.js`, which the fallback of #89 would rely on, are unchanged.
- **The shapes of the known consumers** use neither `sh:not` nor `sh:qualifiedValueShape`, so their validation results do not change.
- **Own review** (correctness and edge cases; security and supply chain; tests and documentation; then a reviewer who tried to refute each finding). An instrumented probe logged every read of the 1.1.3 engine over 26 shape variants: the new analysis covers all of them, the old one missed reads in 12 of 17. Seven findings, none refuted, all fixed here:
  - the test for two values of `sh:not` did not test each value's read;
  - the mutation claim, the number of rewritten cases, "below a value node", the wording on the `@rdfjs` patches and on the engine's diff were inaccurate;
  - the disjoint count was presented as correct without the cache problem below.
  One finding outside the diff adds a form to #76 and is [#102](https://github.com/SynArch-NL/HealthyData/issues/102).
- **External review:** a P1 that 1.1.3 widens the cache's fail-open for disjoint counts. It was not refuted (pinning 1.1.2 would not fix it either, as 1.1.2 fails open with two siblings). The owner of the repository chose to refuse the construct until #102 is fixed, which the worker now does.
- **Own review of the refusal** (the same three lenses and a refuting reviewer): no way around it was found; every spelling the engine reads as true is refused, and a client without `shapes:write` cannot write the flag. Three findings were fixed:
  - the decision was not recorded, so it is ADR 0004;
  - the README did not say what a dataset that already holds such a shape does;
  - the Summary still said the worker allows all three constructs.
  Four findings were refuted. A further form of the same cache, one named qualified value shape on two sibling property shapes, is added to #102.

## Remarks

- For other consumers the results can change, as SHACL requires:
  - a shape with several values of `sh:not` now validates instead of failing with 503;
  - a qualified value shape below a value node checks the qualified values.
- **shacl-engine's result cache** replays only the results stored under a shape's own id, not those of its nested property shapes. A disjoint sibling with a nested property shape that was already validated at the same value can therefore count as conforming, so a value that should count is left out. 1.1.3 widens a fail-open that 1.1.2 had with two siblings; refusing `sh:qualifiedValueShapesDisjoint true` closes it. The same cache makes both modes miss a violation when a named shape is reached twice within one root shape, which is not new and stays open. [#102](https://github.com/SynArch-NL/HealthyData/issues/102) and [#76](https://github.com/SynArch-NL/HealthyData/issues/76) cover them.
- **Refusing the construct is a change of contract:** a shape write with `sh:qualifiedValueShapesDisjoint true` now answers 400 `InvalidShapesGraph`. A dataset that already holds such a shape refuses every write until a transaction removes it. The known consumers' shapes do not use it.
