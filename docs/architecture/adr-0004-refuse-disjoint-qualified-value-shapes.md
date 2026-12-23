# ADR 0004: HD refuses `sh:qualifiedValueShapesDisjoint true` until the engine counts it correctly

- Status: accepted (2026-11-15; amended 2026-12-23, [#102](https://github.com/SynArch-NL/HealthyData/issues/102): the refusal stays after the worker stopped the engine's replay, [ADR 0013](adr-0013-validate-each-visit-of-a-shape.md))
- Date: 2026-11-15
- Related: [#91](https://github.com/SynArch-NL/HealthyData/issues/91), [#102](https://github.com/SynArch-NL/HealthyData/issues/102), [#76](https://github.com/SynArch-NL/HealthyData/issues/76), `src/validation/shacl/worker/shapes.ts` (`checkShapes`), `docs/commits/2026-11-15-shacl-engine-1.1.3.md`

## Context

HD validates every write with shacl-engine, and refuses a write that violates the stored shapes. shacl-engine caches the result of a shape per focus node and replays only the results stored under that shape's own id. The results of a nested property shape are stored under the property shape's id, so a shape that failed only through a nested property shape is replayed as conforming (#102).

With `sh:qualifiedValueShapesDisjoint true`, a qualified count leaves out every value that conforms to a sibling qualified value shape. Through the cache, a sibling with a nested property shape that was already validated at the same value can look conforming, so a value that should count is left out and a `sh:qualifiedMaxCount` violation passes. HD would then commit data that the shapes refuse. shacl-engine 1.1.2 did this when every sibling looked conforming. 1.1.3, which HD needs for its other corrections, does it when one sibling does. Staying on 1.1.2 would not close the gap.

The known consumers' shapes do not use the construct.

## Decision

The SHACL worker refuses a shapes graph in which `sh:qualifiedValueShapesDisjoint` is `true` (or `"1"^^xsd:boolean`) with `InvalidShapesGraph` (400), wherever the triple occurs in the shapes graph. `false` is accepted as before. `/validation/capabilities` lists `sh:qualifiedValueShapesDisjoint true` as unsupported. The refusal ends when shacl-engine counts disjoint qualified values correctly: #102 accepts the construct again, and a new decision supersedes this one.

Amended 2026-12-23: the refusal stays after #102. Since #102 the worker validates a shape wherever a validation reaches it, and no longer lets the engine replay its results ([ADR 0013](adr-0013-validate-each-visit-of-a-shape.md)). The two known forms in which the engine left a value out of a disjoint count, the one of the report to its maintainer and the second form of #102, then give SHACL's count on the engine itself. The owner decided on 2026-12-22 that the construct stays refused all the same: supporting it needs a design of its own, and two forms are no evidence that every disjoint count is right. Revisiting this decision may become an issue of its own; the refusal, its message and the capabilities stay as they are.

## Consequences

- **Validation fails closed.** A shape write with the construct answers 400, so the gap cannot reach the data.
- **A dataset that already holds such a shape is blocked.** Every validated write, dry run and validation of the stored dataset answers 400. Reading still works. A write with `shapes:write` that deletes the triple, or sets it to `false`, restores writing; the counts then no longer exclude sibling values, so the shape may need to change in the same transaction.
- **The refusal is wider than strictly needed.** It applies where the engine ignores the flag, such as a deactivated shape or a node without `sh:qualifiedValueShape`, because a check that follows siblings and deactivation is more code and more room for a way around it.
- **Other forms of the same cache stay open:** a named shape reached twice at the same focus node, with or without qualified value shapes (#102, and #76 across root shapes). (Amended 2026-12-23: closed by ADR 0013, which validates a shape at each visit.)

## Options considered

- **Accept the gap until the engine is fixed.** No change of contract, and data that violates the shapes can be committed. Not chosen.
- **Stay on shacl-engine 1.1.2.** It fails open in the same way with two siblings, crashes on more than one value of `sh:not`, and checks a qualified value shape below a value node on the wrong node. Not chosen.
- **Refuse the construct only where the engine uses it.** Narrower, and harder to keep without a way around it. Not chosen.
