# HD refuses or lists where its validation deviates from SHACL Core

## Summary

Issue [#142](https://github.com/SynArch-NL/HealthyData/issues/142). `GET /validation/capabilities` reports the profile "SHACL Core 1.0", but shacl-engine deviates from SHACL Core in places that were neither refused nor listed. A shape author got verdicts the specification does not give.

The owner decided per deviation, recorded in [ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md).

HD now refuses with `InvalidShapesGraph` (400):
- `sh:flags` other than `i`, `m` and `s`: the stateful `g` and `y` made a verdict depend on the order of the values;
- a `sh:pattern` that can backtrack exponentially: one in which a repeated part holds a quantifier whose count varies, one with more than 25 varying quantifiers, or one with syntax the check cannot read. Such a pattern can hold the validation lock;
- a `sh:languageIn` member with an upper-case letter, or the wildcard `"*"`, which could never match a stored tag.

Documented instead, with draft upstream reports on #142:
- the allowed properties of closed shapes: the first predicate of every path, and not the path of a deactivated property shape;
- implicit class targets: every node shape, and no property shape;
- the prefix match of `sh:languageIn`;
- the JavaScript dialect of `sh:pattern`.

`sh:qualifiedValueShapesDisjoint false` no longer switches incremental validation off.

A run of the W3C SHACL Core test suite against the worker passes 92 of 98 tests. The six others are refusals by design and one blank node focus node.

## Changes included

- `src/validation/shacl/core-worker-source.ts`: the shape check refuses the flags, patterns and `sh:languageIn` members above. The pattern check (`riskyPattern`) walks the parse tree of ret, the parser that safe-regex2 uses, loaded in the worker with the RDF/JS modules.
- `src/validation/shacl/core-read-patterns.ts`: `analyzeShapes` reports `incremental: false` only for `sh:qualifiedValueShapesDisjoint true`.
- `src/validation/shacl/core-validation.service.ts`: `capabilities().unsupported` lists the three refusals.
- `package.json`, `package-lock.json`: ret 0.5.1 as a dependency of its own, pinned. It was already installed through Fastify's router, so the lockfile changes by one line.
- `tests/validation/shacl-core-deviations.spec.ts` (new):
  - the refused and accepted flags and `sh:languageIn` members;
  - the refused and accepted patterns: among the accepted ones the known consumers' patterns and common ones with optional parts and fixed counts, and a postcode pattern judging values;
  - `\p{Lu}` without a Unicode flag;
  - `sh:qualifiedValueShapesDisjoint false` and `true` in the analysis;
  - the capabilities;
  - the documented deviations, pinned so that an update of the engine that changes one shows: each path form of a closed shape, a deactivated property shape, and the implicit class targets of node and property shapes.
- `docs/architecture/adr-0006-deviations-from-shacl-core.md` (new) and the decision index.
- README: the refused constructs in "SHACL Core validation", and the pattern dialect, the `sh:languageIn` rule and the documented deviations in "Storing shapes".
- `docs/architecture/incremental-validation.md`: only `sh:qualifiedValueShapesDisjoint true` is not incremental.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 74 files, 860 tests.
- Each check was removed on its own, with `tests/validation/shacl-core-deviations.spec.ts` run against it:

  | Removed | Failing tests |
  | --- | --- |
  | The flags check | 7: the six refused flag sets and the order case |
  | The `sh:languageIn` case check | 2 |
  | The `sh:languageIn` wildcard check | 1 |
  | The pattern check's refusal of a varying quantifier in a repeated part | 6 |
  | An optional part counted as repeated | 4: the accepted patterns with an optional part |
  | A fixed count counted as varying | 2 |
  | No limit on varying quantifiers | 1 |
  | A pattern the parser cannot read accepted | 1 |
  | `false` stays incremental (back to refusing any value) | 1 |

- **The conformance run.** The method and the table of the six tests that do not pass are in ADR 0006:
  - suite `w3c/data-shapes`, `data-shapes-test-suite/tests/core` at `e79670a`, 98 tests;
  - data and shapes graph of each test joined, as HD stores them, with blank nodes turned into IRIs;
  - compared on `sh:conforms` and on the set of focus node, constraint component and severity.

  The runner was a temporary test file outside this commit.
- The known consumers' shapes were searched for `sh:pattern`, `sh:flags` and `sh:languageIn`. Their four patterns have one level of repetition, pass the check, and are in the test as accepted patterns.

## Remarks

- The issue asked to consider a length bound or a linear-time engine for patterns. The owner chose a static check: RE2 would need a patch of shacl-engine, and a length bound does not stop `^(a+)+$` on short values. ADR 0006 lists the options.
- **Own review:** one reviewer for correctness, edge cases and security, one for tests and documentation, and each finding then checked by a separate refuter. Eight findings were confirmed and fixed:
  - The closed-shape deviation was broader than documented: the engine allows the first predicate of every path, and not a deactivated shape's path. It is now documented and pinned for each path form.
  - Two deviations were missing: property shapes get no implicit class target, which is documented, and the `sh:languageIn` wildcard, which is refused.
  - safe-regex2's check counted `?` and `{n}` too, and so refused common date and postcode patterns. On the owner's choice it was replaced by a check on the same parser that refuses a varying quantifier inside a repeated part, and counts only varying quantifiers.
  - Wording in the README was fixed: the recovery instruction, and the sentence that said `sh:languageIn` and `sh:pattern` behave as specified. So was a sentence in `incremental-validation.md`, and the draft upstream reports.

  Two findings were refuted. The refusal of an ambiguous path is older than this change and follows SHACL 2.3.1. `sh:qualifiedValueShapesDisjoint false` reads exactly as a missing parameter, which the existing equivalence cases cover.
