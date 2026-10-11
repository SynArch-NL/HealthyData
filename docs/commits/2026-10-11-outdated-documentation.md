# Outdated documentation

## Summary

Several parts of the documentation and the OpenAPI descriptions still described the API from before the SHACL Core validation, and some instructions were wrong:

- The README told readers to store `sh:in` as repeated triples. The SHACL Core validation requires an RDF list and rejects repeated `sh:in` triples with `InvalidShapesGraph` (400).
- The README said the API no longer writes metadata triples. Writes do store annotation triples for the object when OneDB storage would lose its RDF term kind or datatype.
- `docs/api/api-layer.md` and the OpenAPI descriptions of `POST /triples` and `POST /triples/batch` described validation of the projected subject graph against a pragmatic SHACL subset. Writes are validated with SHACL Core against the stored shapes before the commit.
- The route table in `docs/api/api-layer.md` lacked `POST /triples/transaction`, `POST /triples/subjects/search`, `GET /validation/capabilities` and `POST /validation/dataset`.
- The quick API flow ran the integration tests in the Docker stack without saying that they empty the development database there.

## Changes included

- `README.md`
  - architecture tree, the complete list of triple routes with the page limits;
  - new section "Storing shapes": the storage contract for shapes (IRIs instead of blank nodes, RDF lists, literal datatypes of SHACL parameters) with an example;
  - new section "Legacy JSON shape adapters", replacing "Historical SHACL subset" and "Triple-backed shapes": what the three subject routes do on the SHACL Core engine;
  - "RDF semantics": how reads derive RDF terms and when writes store annotation triples;
  - test bootstrap and quick flow: which database the e2e tests empty.
- `docs/api/api-layer.md`: layer table, route table, write flow of `POST /triples`, batch modes, a section on `POST /triples/transaction`, the validation API, DTO validation under esbuild, and a table of status codes.
- `docs/architecture/core-api-boundaries.md`: SHACL Core validation is a core responsibility; validation beyond Core and inference beyond `rdfs:subClassOf` stay outside; `CoreDatasetRepository` is the adapter boundary of the validation, `ShapeCatalog` and `SubjectGraphRepository` serve the legacy adapters.
- OpenAPI descriptions in `src/api/triples/triples.controller.ts`, `src/api/validation/validation.contracts.ts` and `src/api/validation/validation.controller.ts`; `GET /validation/capabilities` and `POST /validation/dataset` get an `@ApiOperation` description. Only descriptions change.
- `AGENTS.md`: annotation triples are stored for the object.

## Verification

- Every corrected statement was checked against the code: the routes in the controllers, `persistObjectSemantics` and `createValidatedTripleInTransaction` in `triple.service.ts`, the list and parameter checks in `core-worker-source.ts`, the structural nodes in the worker, `ShapeRepository` and `CoreValidationService.explicit`.
- `npm run typecheck` and `npm run build`.
- The unit tests (`npx vitest run --exclude "tests/**/*.e2e-spec.ts"`).

## Remarks

- Historical commit notes stay as they were; they describe the code at the time.
- Clients that keep a snapshot of the OpenAPI contract see changed description texts and two new operation descriptions; schemas, routes and limits are unchanged.
