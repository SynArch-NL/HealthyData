# HD refuses the property paths that the engine does not evaluate

## Summary

Issue [#116](https://github.com/SynArch-NL/HealthyData/issues/116). shacl-engine evaluates only flat property paths. Its `parsePath` takes one step, or a sequence of two or more steps. A step is one of:
- a predicate;
- one operator around a predicate (`sh:inversePath`, `sh:zeroOrOnePath`, `sh:zeroOrMorePath`, `sh:oneOrMorePath`);
- `sh:alternativePath` of predicates.

It reads any other operand as a predicate. The shape check of the worker accepted nested forms anyway, so a constraint on such a path found no or too few values and was silently not checked, in both validation modes. A sequence inside a sequence made the engine fail with a 503 as soon as the shape had a focus node, and `rdf:nil` as the whole path was read as an empty sequence, whose value is the focus node itself.

On the owner's decision, the shape check now refuses every path form the engine does not evaluate with `InvalidShapesGraph` (400). The decision is recorded as an amendment of [ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md), and a draft upstream report is on #116.

## Changes included

- `src/validation/shacl/core-worker-source.ts`: `path()` knows where a path node stands (the path itself, a step of a sequence, an operand). It refuses:
  - an operator or a sequence where the engine evaluates only a predicate (the operand of an operator, a member of an alternative);
  - a sequence inside a sequence;
  - `rdf:nil` as the whole path.
- `src/validation/shacl/core-validation.service.ts`: `capabilities().unsupported` lists the refused paths, `rdf:nil` as the whole path included.
- `tests/validation/property-paths.spec.ts` (new), one case per path form of SHACL Core:
  - **Accepted forms** compare the set of values the engine finds with the set that a small reference evaluator of SHACL 2.3.1 gives: a predicate, inverse, sequence, alternative, the three repetitions, sequences with an inverse, alternative, zero-or-one or one-or-more step, and a sequence of three steps.
  - **Refused forms:** nine nested forms, each with its message, `rdf:nil` as the whole path (and accepted as a step), and the shapes of the issue.
  - A sequence with a zero-or-more step among the accepted forms.
- `tests/nested-paths.e2e-spec.ts` (new), in both validation modes:
  - the shapes of the issue answer 400;
  - the issue's control with a flat inverse path still refuses the data.
- `tests/auth.e2e-spec.ts`: two tests stored nested paths to test the `shapes:write` check and the reading of the shape triples. They now use supported forms: a list under `sh:alternativePath`, an inverse step of a sequence, and path nodes stored before the shape. The walk back over `rdf:first` in `touchesStoredShapes`, which the nested sequence tested, has an attempt of its own: a predicate of the shapes' lists made a list.
- README: the supported and refused path forms in "Storing shapes", and the refusal next to the others in "SHACL Core validation".
- ADR 0006 and its row in the decision index: the amendment.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 80 files, 929 tests.
- Without the check on an operand, nine refusal cases fail. Without the check on a nested sequence, that case fails with the engine's 503 instead of the 400. Without the walk over `rdf:first` in `touchesStoredShapes`, the new attempt answers 400 instead of 403.
- With the refusal in place, every accepted form finds exactly the values that SHACL defines.

## Remarks

- `analyzeShapes` still derives read patterns for nested forms; the worker refuses them first, so they no longer reach it.
- **Own review:** one reviewer for correctness, edge cases and security, one for tests and documentation, and each finding then checked by a separate refuter. Confirmed and fixed:
  - the description left out a single step as the whole path;
  - `rdf:nil` as the whole path was accepted though the engine reads it as an empty sequence;
  - the rewritten scope test no longer covered the walk over `rdf:first`;
  - two missing nestings in the tests;
  - the dates;
  - the 503's condition, and the data behind the upstream draft's table.

  Codex's review then found that `capabilities()` did not list the refusal of `rdf:nil`; it does now.

  Refuted: the capabilities string does cover an alternative with a member that is not a predicate. The cost of repetition paths in the engine, on `main` already, is #194.
