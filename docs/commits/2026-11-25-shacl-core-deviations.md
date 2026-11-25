# HD refuses or lists where its validation deviates from SHACL Core

## Summary

Issue [#142](https://github.com/SynArch-NL/HealthyData/issues/142). `GET /validation/capabilities` reports the profile "SHACL Core 1.0", but shacl-engine deviates from SHACL Core in places that were neither refused nor listed. A shape author got verdicts the specification does not give.

The owner decided per deviation, recorded in [ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md).

HD now refuses with `InvalidShapesGraph` (400):
- `sh:flags` other than `i`, `m` and `s`: the stateful `g` and `y` made a verdict depend on the order of the values;
- a `sh:pattern` with nested quantifiers, more than 25 repetitions, or syntax the check cannot read: such a pattern can take exponential time and hold the validation lock;
- a `sh:languageIn` member with an upper-case letter, which could never match a stored tag.

Documented instead, with draft upstream reports on #142:
- closed shapes with an inverse path;
- implicit class targets without `rdfs:Class`;
- the prefix match of `sh:languageIn`;
- the JavaScript dialect of `sh:pattern`.

`sh:qualifiedValueShapesDisjoint false` no longer switches incremental validation off.

A run of the W3C SHACL Core test suite against the worker passes 92 of 98 tests. The six others are refusals by design and one blank node focus node.

## Changes included

- `src/validation/shacl/core-worker-source.ts`: the shape check refuses the flags, patterns and `sh:languageIn` members above. The pattern check is safe-regex2's, loaded in the worker with the RDF/JS modules.
- `src/validation/shacl/core-read-patterns.ts`: `analyzeShapes` reports `incremental: false` only for `sh:qualifiedValueShapesDisjoint true`.
- `src/validation/shacl/core-validation.service.ts`: `capabilities().unsupported` lists the three refusals.
- `package.json`, `package-lock.json`: safe-regex2 5.1.2 as a dependency of its own, pinned. It was already installed through Fastify's router, so the lockfile changes by one line.
- `tests/validation/shacl-core-deviations.spec.ts` (new):
  - the refused and accepted flags, patterns (among them the patterns of the known consumers' shapes) and `sh:languageIn` members;
  - `\p{Lu}` without a Unicode flag;
  - `sh:qualifiedValueShapesDisjoint false` and `true` in the analysis;
  - the capabilities;
  - the documented deviations, pinned so that an update of the engine that changes one shows.
- `docs/architecture/adr-0006-deviations-from-shacl-core.md` (new) and the decision index.
- README: the refused constructs in "SHACL Core validation", and the pattern dialect, the `sh:languageIn` rule and the documented deviations in "Storing shapes".
- `docs/architecture/incremental-validation.md`: only `sh:qualifiedValueShapesDisjoint true` is not incremental.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 74 files, 839 tests.
- Each check was removed on its own, with `tests/validation/shacl-core-deviations.spec.ts` run against it:

  | Removed | Failing tests |
  | --- | --- |
  | The flags check | 7: the six refused flag sets and the order case |
  | The `sh:languageIn` case check | 2 |
  | The pattern check | 5: the five refused patterns |
  | `false` stays incremental (back to refusing any value) | 1 |

- **The conformance run.** The method and the table of the six tests that do not pass are in ADR 0006:
  - suite `w3c/data-shapes`, `data-shapes-test-suite/tests/core` at `e79670a`, 98 tests;
  - data and shapes graph of each test joined, as HD stores them, with blank nodes turned into IRIs;
  - compared on `sh:conforms` and on the set of focus node, constraint component and severity.

  The runner was a temporary test file outside this commit.
- The known consumers' shapes were searched for `sh:pattern`, `sh:flags` and `sh:languageIn`. Their four patterns have one level of repetition, pass the check, and are in the test as accepted patterns.

## Remarks

- The issue asked to consider a length bound or a linear-time engine for patterns. The owner chose the static check: RE2 would need a patch of shacl-engine, and a length bound does not stop `^(a+)+$` on short values. ADR 0006 lists the options.
- The own review is still to come.
