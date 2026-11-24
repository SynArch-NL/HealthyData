# validation:read reads no subject graph and starts no validation

## Summary

Issue [#125](https://github.com/SynArch-NL/HealthyData/issues/125). `GET /validation/subjects/:subjectValueListId/shapes` needs `validation:read`. With `includeGraph=true` it returned the stored value and all triples of any `valueList` id, literal values included, so a client given `validation:read` and not `triples:read` could read the store id by id. To return the shape triples it ran a full validation of the whole dataset in the single validation worker, under the audit timeout, so parallel calls queued full validations ahead of every write.

With `includeGraph=true` the route now needs `triples:read` as well: otherwise it answers 403 `triples:read scope required` and writes a `refused` line in the audit log, as the guard does for a missing scope.

The shape triples are now read instead of validated. `CoreDatasetRepository.readShapeTriples` works in three steps:
- It reads the triples with SHACL predicates, `rdf:first`, `rdf:rest`, `rdfs:subClassOf` and `owl:imports`, and the `rdf:type` triples of `sh:NodeShape` and `sh:PropertyShape`.
- It walks the shapes, their lists and their path nodes as the worker's shape check does. The roots are the worker's: a subject with a SHACL Core parameter, or one of the two shape classes. The walk visits each node once per role, whatever the order of the triples.
- It reads all triples of the nodes it finds.

Both reads run in one read-only snapshot. No job reaches the worker.

## Changes included

- `src/api/validation/validation.controller.ts`: the extra scope for `includeGraph=true` and its refusal line; the shape triples from `readShapeTriples`.
- `src/validation/shacl/core-dataset.ts`: `readShapeTriples` and `shapeNodes`, a work list with one memo per role.
- `src/validation/shacl/shacl-core-parameters.ts` (new): the SHACL Core parameters the validator accepts. `shapeNodes` takes its roots from this list, and the worker's source is built with the same list, so the two cannot drift.
- `src/auth/client-authenticator.ts`: `writeRefusalLine`, which the guard's refusals and the handler share.
- `src/infrastructure/db/database.service.ts`: `transaction(…, { readOnlySnapshot: true })`, which begins `REPEATABLE READ READ ONLY`.
- `src/auth/audit.interceptor.ts`: no second line for a request that a handler refused and logged itself.
- `src/validation/shacl/core-validation.service.ts`: `inspectShapes`, which only this route used, is gone.
- `tests/auth.e2e-spec.ts`:
  - The scope check: a client with only `validation:read` gets 403 and its refusal line with `includeGraph=true`, and the summaries without it. A client with `triples:read` gets the subject graph. No validation runs.
  - The comparison with the worker: `readShapeTriples` returns the same triples as the worker collects. The shapes are stored in the orders a client uses:
    - a class hierarchy before the shape on the same IRI;
    - path nodes and lists before the shapes that name them;
    - shapes reached only by reference (`sh:node`, `sh:not`, `sh:qualifiedValueShape`, a member of `sh:or`, `sh:and` over a list shared with `sh:in`);
    - a list node that is also a shape.

    The result contains none of a data node, an RDF list in data, a stored validation report or a prefix declaration.
- `tests/validation/shape-nodes.spec.ts` (new): `shapeNodes` finds the same nodes in every order tried (reversed, every rotation, twenty shuffles). It takes the worker's roots only, and walks a path nested 10,000 levels deep.
- `tests/auth/audit.interceptor.spec.ts`: one line for a request that a handler refused itself, also with `AUDIT_LOG_READS=true`.
- `tests/db/read-only-snapshot.e2e-spec.ts` (new): such a transaction keeps one snapshot while another commits, and refuses a write.
- Documentation:
  - ADR 0001 (decision 2, `validation:read`);
  - `docs/api/api-layer.md` (the route and scope tables, and the 403 cases);
  - the route table of the authentication plan, and a comment in `tests/auth/route-scopes.spec.ts`;
  - the `includeGraph` description;
  - the README.

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16.
- On the first version of `shapeNodes`, the new unit test fails in all three cases and the extended comparison test fails too. Restoring the second audit line also fails its test.
- Own review: three reviewers (correctness, security, tests and documentation), then a reviewer who tried to refute every finding. These findings stood and are fixed:
  - **The walk depended on the order of the triples.** One visited set served every role. So a path node stored before its `sh:path`, a class hierarchy stored before its shape, a list shared by `sh:in` and `sh:and`, or a list node that is also a shape lost triples.
  - **The walk took more roots than the worker.** Any `sh:` predicate or `sh:` type counted, so a stored validation report or prefix declaration came back as shape triples.
  - **The recursion had no bound.** It ran out of stack at about 4,000 nested path levels.
  - **The comparison test did not prove the walk.** Every shape in it was a root of its own.
  - **The new 403 wrote no audit line.**
  - **The route table of the plan, the `includeGraph` description and the 403 cases of `docs/api/api-layer.md` did not name the extra scope.**
  - **This note claimed coverage that the test did not give.**

  Codex's reviews found four more, all fixed:
  - the two reads of `readShapeTriples` could combine two states when a shape write committed in between;
  - the refusal line left out the end user of `x-on-behalf-of`, which the guard's line names;
  - the roots left out the worker's unsupported extension predicates (`sh:sparql`, `sh:js`, `sh:rule`, `sh:target`, `sh:expression`, `sh:values`), so such a shape, written outside the API, was left out; the list is now shared with the worker too;
  - likewise the subjects of `owl:imports` and of the SHACL classes the worker refuses (`sh:ConstraintComponent`, `sh:JSConstraint`, `sh:SPARQLConstraint`, `sh:SPARQLTarget`): their triples are now returned, so a store the validator refuses shows why, and that class list is shared with the worker as well.

  Codex's last review found two more, both fixed:
  - the structure read selects the lists and class hierarchies of data as well, without the bound the old full read had; that read now takes at most `SHACL_MAX_DATA_TRIPLES` triples and answers 503 `ValidationResourceLimit` above it, as a full read does (the second read, of the shape nodes' triples, stays a part of a store that validated writes keep below that limit);
  - the worker took a subject typed with a literal that spells `sh:NodeShape` or `sh:PropertyShape` as a shape, where `readShapeTriples`, `touchesStoredShapes` and the engine take an IRI only; the worker now requires an IRI for that root too (`tests/validation/core-validation.spec.ts`). This changes a verdict: an unreferenced `S rdf:type "…#PropertyShape"` (a literal) answered 400 and is now an ordinary data triple. It is part of #124, whose other by-value comparisons of `rdf:type` in the worker stay with #124.

  Own review of that last commit (Codex reviews four commits of a pull request at most): the boundary of the limit is now tested with a data list, and this note is corrected.

  Refuted or out of scope:
  - that `x-required-scopes` must name the extra scope (the description says it, as for `shapes:write`);
  - that a client with `validation:read` still learns whether an id exists and which shape-targeted classes it has (what the route is for; #125 accepts the summaries);
  - at first, that `readShapeTriples` needs a cap of its own; Codex's last review showed that the structure read takes the lists of data too, and it is capped now.

## Remarks

- No known consumer calls the route with `includeGraph=true`.
- Two deliberate differences with the worker remain, both with literals that name no node of the store; `readShapeTriples` takes IRIs only, as `touchesStoredShapes` does:
  - the worker counts a literal subject with a SHACL parameter as a shape;
  - it refuses a literal `rdf:type` that spells one of the refused classes, which `readShapeTriples` does not return. This is #124's.
