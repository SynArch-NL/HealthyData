# Nested `sh:class` read patterns: external review fix

## Summary

The external review of #73 (head `2ba157a`) found a P2: the review fix for qualified value shapes collected every `sh:qualifiedValueShape` both at the values of its property shape and again at the node of that property shape, recursively. A chain of qualified value shapes nested in each other doubled the work at every level: eighteen levels took about 19 seconds in `analyzeShapes`, which runs synchronously outside the validation worker and its timeout, and a few more levels could block the event loop or exhaust memory. Writing such shapes needs `shapes:write`, but a slow analysis would hold up every write of the instance.

The analysis now follows the engine instead of collecting twice. shacl-engine 1.1.2 validates a qualified value shape with the qualified value as focus node, but keeps the value node of the context of the property shape that holds it, and a node shape runs its value constraints and nested shapes on the value node of its context. `collect` therefore carries where that value node lies (`inherited`): a node shape applies `sh:class` and its nested shapes there, a property shape resets it to its values for its nested shapes, and a qualified value shape keeps it. At every level of nested qualified shapes that is the same node, so each shape is collected once per path branch.

## Changes included

- `src/validation/shacl/core-read-patterns.ts`: `collect` takes the inherited value node; the second collection of a qualified value shape is gone; a `sh:qualifiedValueShape` on a node shape, which shacl-engine ignores, is no longer collected.
- `tests/validation/incremental-equivalence.spec.ts`: a chain of twelve qualified value shapes, each with its own predicate, gives fewer than 1,000 read patterns (about 200; more than 24,000 with the doubling).
- `docs/architecture/incremental-validation.md`: how the analysis follows the engine for qualified value shapes.

## Verification

- `npm run typecheck`, `npm run build` and `npm test` against a temporary PostgreSQL 16.
- `analyzeShapes` on the chain of the review: twelve levels 1.7 ms (208 ms before), eighteen 2.6 ms, fifty 18.5 ms. The number of patterns grows with the square of the depth, because every property shape is also collected as a root, as on `main`.
- The new chain test fails on `2ba157a`. The eight cases that compare a full and an incremental validation for a qualified value shape below a value node still pass, and fail when a qualified value shape no longer keeps the inherited node or a node shape ignores it. The sixteen reproduction cases of the own review agree with a full validation, as does a run of 3,000 random cases with ten templates of qualified value shapes below a value node.
- **Own review of this fix:** one reviewer tried to break the model of the inherited value node against shacl-engine's source; 7,688 generated cases gave no difference between the modes, and variants that drop the inherited node were caught. Its two documentation findings are fixed in the next commit; its other findings were already on `main` and are issues ([#75](https://github.com/SynArch-NL/HealthyData/issues/75) and [#76](https://github.com/SynArch-NL/HealthyData/issues/76) widened, [#77](https://github.com/SynArch-NL/HealthyData/issues/77), [#78](https://github.com/SynArch-NL/HealthyData/issues/78)).
- With the shapes of OneDB-Scheduler the read patterns, the 45 reader queries of a subgraph and the effect of renaming a user are unchanged; the read patterns of the WebArchi shapes still equal those on `main`.

## Remarks

- Not changed here, as on `main`: other structures still make the analysis take time exponential in their depth, such as a shape reached along several routes, an optional or alternative path step per level, or a sequence of n alternatives of two members (2^n step sequences). That is [#77](https://github.com/SynArch-NL/HealthyData/issues/77).
