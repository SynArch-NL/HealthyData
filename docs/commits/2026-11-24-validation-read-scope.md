# validation:read reads no subject graph and starts no validation

## Summary

Issue [#125](https://github.com/SynArch-NL/HealthyData/issues/125). `GET /validation/subjects/:subjectValueListId/shapes` needs `validation:read`. With `includeGraph=true` it returned the stored value and all triples of any `valueList` id, literal values included, so a client given `validation:read` and not `triples:read` could read the store id by id. To return the shape triples it ran a full validation of the whole dataset in the single validation worker, under the audit timeout, so parallel calls queued full validations ahead of every write.

With `includeGraph=true` the route now needs `triples:read` as well (403 `triples:read scope required` otherwise). The shape triples are read: `CoreDatasetRepository.readShapeTriples` reads the triples with SHACL, list and subclass predicates, walks the shapes, their lists and their path nodes as the worker's shape check does, and reads all triples of the nodes it finds. No job reaches the worker.

## Changes included

- `src/api/validation/validation.controller.ts`: the extra scope for `includeGraph=true`; the shape triples from `readShapeTriples`.
- `src/validation/shacl/core-dataset.ts`: `readShapeTriples` and `shapeNodes`.
- `src/validation/shacl/core-validation.service.ts`: `inspectShapes`, which only this route used, is gone.
- `tests/auth.e2e-spec.ts`: a client with only `validation:read` gets 403 with `includeGraph=true` and the summaries without it, a client with `triples:read` gets the subject graph, and no validation runs; `readShapeTriples` returns the same triples as the worker collects for shapes with nested shapes, logical lists, `sh:in`, a sequence path with an inverse path node and a subclass, and none of a data node or an RDF list in data.
- ADR 0001 (decision 2, `validation:read`), `docs/api/api-layer.md` (the route and scope tables) and the README.

## Verification

- `npm run typecheck` passes; the full suite passes against a disposable PostgreSQL 16.

## Remarks

- No known consumer calls the route with `includeGraph=true`.
