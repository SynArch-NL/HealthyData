# HD refuses the property paths that the engine does not evaluate

## Summary

Issue [#116](https://github.com/SynArch-NL/HealthyData/issues/116). shacl-engine evaluates only flat property paths. Its `parsePath` takes a predicate, or a sequence of steps. A step is one of:
- a predicate;
- one operator around a predicate (`sh:inversePath`, `sh:zeroOrOnePath`, `sh:zeroOrMorePath`, `sh:oneOrMorePath`);
- `sh:alternativePath` of predicates.

It reads any other operand as a predicate. The shape check of the worker accepted nested forms anyway, so a constraint on such a path found no or too few values and was silently not checked, in both validation modes. A sequence inside a sequence made the engine fail with a 503.

On the owner's decision, the shape check now refuses every path form the engine does not evaluate with `InvalidShapesGraph` (400). The decision is recorded as an amendment of [ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md), and a draft upstream report is on #116.

## Changes included

- `src/validation/shacl/core-worker-source.ts`: `path()` knows where a path node stands (the path itself, a step of a sequence, an operand). It refuses:
  - an operator or a sequence where the engine evaluates only a predicate (the operand of an operator, a member of an alternative);
  - a sequence inside a sequence.
- `src/validation/shacl/core-validation.service.ts`: `capabilities().unsupported` lists the refused paths.
- `tests/validation/property-paths.spec.ts` (new), one case per path form of SHACL Core:
  - **Accepted forms** compare the set of values the engine finds with the set that a small reference evaluator of SHACL 2.3.1 gives: a predicate, inverse, sequence, alternative, the three repetitions, sequences with an inverse, alternative, zero-or-one or one-or-more step, and a sequence of three steps.
  - **Refused forms:** eight nested forms, each with its message, and the shapes of the issue.
- `tests/nested-paths.e2e-spec.ts` (new), in both validation modes:
  - the shapes of the issue answer 400;
  - the issue's control with a flat inverse path still refuses the data.
- `tests/auth.e2e-spec.ts`: two tests stored nested paths to test the `shapes:write` check and the reading of the shape triples. They now use supported forms that test the same: a list under `sh:alternativePath`, an inverse step of a sequence, and path nodes stored before the shape.
- README: the supported and refused path forms in "Storing shapes", and the refusal next to the others in "SHACL Core validation".
- ADR 0006 and its row in the decision index: the amendment.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 80 files, 925 tests.
- Without the check on an operand, eight refusal cases fail. Without the check on a nested sequence, that case fails with the engine's 503 instead of the 400.
- With the refusal in place, every accepted form finds exactly the values that SHACL defines.

## Remarks

- `analyzeShapes` still derives read patterns for nested forms; the worker refuses them first, so they no longer reach it.
- The own review is still to come.
