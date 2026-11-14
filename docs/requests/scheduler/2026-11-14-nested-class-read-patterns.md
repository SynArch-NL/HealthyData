# Request: incremental validation reads only `rdf:type` through a nested `sh:class`

- **Filed by:** OneDB-Scheduler
- **Issue:** (follows)
- **Kind:** bug
- **Urgency:** needed: editing a user takes longer than clients wait once a database is populated

## Need

OneDB-Scheduler stores every resource once and points to it, so many subjects refer to the same node. Since signed-in users became the actor of every write, each process resource has `prov:wasAttributedTo` pointing at the user who wrote it. A change to that user (a new display name, a new credential version) should only revalidate the user and the nodes whose verdict can change. That is what `docs/architecture/incremental-validation.md` describes: "A label change of a node thus affects only that node. Referrers through an `sh:class` path are affected only when the `rdf:type` changes."

## Current behavior

The client's shapes check the actor like this:

```turtle
ex:AttributedToRecommended
    sh:path prov:wasAttributedTo ;
    sh:or ( [ sh:class foaf:Person ] [ sh:class acc:User ] ) ;
    sh:maxCount 1 ;
    sh:severity sh:Warning .
```

`analyzeShapes` (`src/validation/shacl/core-read-patterns.ts`) collects the members of `sh:or` as nested shapes on the value nodes. `collect` then always adds a pattern without a predicate for the node that the prefix reaches (`if (prefix.length > 0) add(prefix, undefined, false)`), as if the nested shape read all of the value node's own triples. With that pattern, `affectedFocusNodes` (`src/validation/shacl/core-incremental.ts`) treats every changed triple of the user as a read. It walks `prov:wasAttributedTo` back to every resource that the user ever wrote, and `focusSubgraph` loads all of them.

Measured on the client's test stack after its full smoke suite (incremental validation on, `SHACL_INCREMENTAL_VALIDATION=true`):

- every `POST /triples/transaction` that changes a user node (6 deleted, 6 inserted; also as `dryRun`) takes about 8.3 s;
- transactions of the same size on nodes that nobody refers to take about 100 ms;
- the time grows with the amount of data that the user has written. In production, an administrator's own account edits would get slower with every week of use.

Nothing changes in the references: the `rdf:type` of the user stays the same, so the verdict of the referring resources cannot change.

## Expected behavior

Through a nested shape, a read pattern only covers what that shape reads at its focus node:

- `sh:class` reads `rdf:type` (already added for value nodes);
- nested property shapes add their own path patterns (already the case);
- a read of all of the node's own triples only for constraints that need it, such as `sh:closed` and the pair constraints. `collect` already adds those explicitly.

Targets do not apply to a shape that is used through `sh:node`, `sh:or`, `sh:and`, `sh:xone`, `sh:not` or `sh:qualifiedValueShape`, so they do not need the read either.

Changing a non-type triple of a node then affects only that node and, through `sh:class`, nothing else, as the architecture document already promises. A change of `rdf:type` still affects the referrers. A test in the style of the existing incremental-validation tests could check this: a label change on a node referenced through `sh:or` of `sh:class` members affects only that node, and a type change affects the referrers.

The client prefers this generic fix over reshaping its own constraint: the reference structure is intentional, and checking the class of a referenced node through `sh:or` or `sh:node` is a common SHACL pattern.
