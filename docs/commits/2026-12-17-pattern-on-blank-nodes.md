# sh:pattern holds for no node of the shapes' lists and paths

## Summary

Issue [#221](https://github.com/SynArch-NL/HealthyData/issues/221). The validation worker gives the nodes of the shapes' RDF lists and paths to the engine as blank nodes, labelled by a hash of their IRI (ADR 0005). shacl-engine tests `sh:pattern` against the value of every term, and for such a node that is the label. So a hash that no report shows decided the verdict: `sh:pattern "^[0-9a-f]{64}$"` held, and so did a pattern that any text matches.

In SHACL Core a blank node violates every pattern. HD now gives that verdict, as the engine already did for `sh:minLength` and `sh:maxLength`. It concerns only a value or focus node that is itself a list or path node of a stored shape.

## Changes included

- **`src/validation/shacl/core-worker-source.ts`**, `compilePattern`: HD's own check of `sh:pattern`, passed to the engine through its `validations` option. It is the engine's check with one condition added, that the term is not a blank node. The expression, its flags, the message and the result stay the same.
- **Documentation:** ADR 0006 and its line in the index record the replacement, and the README says that the three constraints hold for none of these nodes.
- **Tests** in `shacl-core-deviations.spec.ts`: four patterns on a list node and on a path node, and an IRI and a literal with and without flags, and the engine's own check on a blank node, which fails when an update changes it; in `incremental-equivalence.spec.ts`: the three constraints on a list node as a value, in both validation modes.

## Verification

- `npm run typecheck`, `npm run build`, `npm run check:build` and `npm test` (95 files, 1,472 tests) against a disposable PostgreSQL.
- Behaviour broken on purpose, one change at a time and restored afterwards. Each of these fails a test: the engine's own check; the condition on blank nodes removed; the flags ignored; an IRI refused as well.
- Without the change, the patterns `^[0-9a-f]{64}$`, `.` and the empty one hold for a list node and a path node, and `^https://` already gave a violation.
- Own review before the pull request was marked ready: correctness and security in one part, tests and documentation in the other, and a third reviewer who tried to refute the findings. For 12,000 random graphs (535,000 results) the answers of `main` and of this branch were identical, the nodes of lists and paths aside. For 2,352 cases with such a node, in 14 positions, each verdict was a violation, in full, in incremental validation and in a dry run. No finding on the behaviour; five P3 findings on the text, all fixed, one of them with the test of the engine's own check.

## Remarks

- **A stored shape can give a verdict it did not give before,** when it puts a pattern on a node that is a list or path node of a shape and the pattern matched the hash: a new violation, or under `sh:not` one less. With full validation a new violation refuses every later write until the shape or the data is changed; `POST /validation/dataset` finds it. No such shape is known.
- No other verdict of the engine depends on the label: the ranges, `sh:lessThan` and `sh:lessThanOrEquals` compare literals only, `sh:datatype` and `sh:languageIn` read what a blank node does not have, and the others compare whole terms. `sh:in` shows the label in its message, where the worker puts the IRI in its place (#216).
