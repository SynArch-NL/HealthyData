# sh:pattern holds for no node of the shapes' lists and paths

## Summary

Issue [#221](https://github.com/SynArch-NL/HealthyData/issues/221). The validation worker gives the nodes of the shapes' RDF lists and paths to the engine as blank nodes, labelled by a hash of their IRI (ADR 0005). shacl-engine tests `sh:pattern` against the value of every term, and for such a node that is the label. So a hash that no client knows decided the verdict: `sh:pattern "^[0-9a-f]{64}$"` held, and so did a pattern that any text matches.

In SHACL Core a blank node violates every pattern. HD now gives that verdict, as the engine already did for `sh:minLength` and `sh:maxLength`. It concerns only a value or focus node that is itself a list or path node of a stored shape.

## Changes included

- **`src/validation/shacl/core-worker-source.ts`**, `compilePattern`: HD's own check of `sh:pattern`, passed to the engine through its `validations` option. It is the engine's check with one condition added, that the term is not a blank node. The expression, its flags, the message and the result stay the same.
- **Documentation:** ADR 0006 and its line in the index record the replacement, and the README says that the three constraints hold for none of these nodes.
- **Tests** in `shacl-core-deviations.spec.ts`: four patterns on a list node and on a path node, and an IRI and a literal with and without flags; in `incremental-equivalence.spec.ts`: the three constraints on a list node as a value, in both validation modes.

## Verification

- `npm run typecheck`, `npm run build`, `npm run check:build` and `npm test` (95 files, 1,471 tests) against a disposable PostgreSQL.
- Behaviour broken on purpose, one change at a time and restored afterwards. Each of these fails a test: the engine's own check; the condition on blank nodes removed; the flags ignored; an IRI refused as well.
- Without the change, the patterns `^[0-9a-f]{64}$`, `.` and the empty one hold for a list node and a path node, and `^https://` already gave a violation.

## Remarks

- **A stored shape can give a verdict it did not give before,** when it puts a pattern on a node that is a list or path node of a shape and the pattern matched the hash. No such shape is known.
- No other constraint of the engine reads the label: the ranges and the pairs compare literals only, `sh:datatype` and `sh:languageIn` read what a blank node does not have, and the others compare whole terms.
