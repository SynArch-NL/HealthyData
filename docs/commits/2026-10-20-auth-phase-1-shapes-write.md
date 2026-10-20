# The `shapes:write` scope (authentication phase 1, step 4)

## Summary

Step 4 of phase 1 of the authentication plan (ADR 0001, decision 2): a write that inserts or deletes a SHACL shape triple needs the `shapes:write` scope on top of the route's scope, so that a client which may change data cannot change the shapes every write is validated against. The guard cannot see parsed triples, so `TripleService` checks it before the transaction starts; a refusal is a `403` with the message `shapes:write scope required`, and nothing is written.

## Changes included

- `src/validation/shacl/core-read-patterns.ts`: `containsShapeTriples(triples, model?)`, true for a SHACL term as subject, predicate or IRI object, or, with a cached shape model, for a triple whose subject is one of the model's shape subjects (shapes, nodes of their lists and paths, classes of their ontology).
- `src/validation/shacl/core-validation.service.ts`: `cachedShapeModel()` exposes the model that incremental validation keeps.
- `src/infrastructure/onedb-triples/triple.service.ts`: `assertShapeScope` before the transaction of `POST /triples`, `POST /triples/batch` (both modes; a best-effort batch is refused as a whole) and `POST /triples/transaction` (also a dry run). Deletions are judged by the stored terms of the named triples, read before the transaction. Without a request client (scripts, unit tests) nothing is restricted.
- `src/auth/auth.config.ts`: `scopeRequiredMessage`, shared by the guard and `TripleService`.
- Tests: `tests/auth/shape-scope.spec.ts` (new: the function with and without a model, and the service with a mocked transaction that a refusal never reaches); `tests/auth.e2e-spec.ts`: a shape insert by a client without `shapes:write` is refused on all three routes and writes nothing, the deletion of a shape triple is refused and the triple stays, a client with the scope does both.
- `docs/architecture/authentication-implementation-plan.md`: the `shapes:write` section as built.

## Verification

- `npm run typecheck`, `npm run build`; `npx vitest run tests` against a disposable PostgreSQL 16 container: 38 files, 270 tests pass.
- HD's development stack (`-p hd-phase1`): a client with `triples:read`, `triples:write` and `triples:transaction` gets `403 shapes:write scope required` for a shape triple on `POST /triples`, on a best-effort `POST /triples/batch` with a data item first, and on a dry run of `POST /triples/transaction`; the number of rows in `Triples` stays the same.

## Remarks

- Deviation from the plan, recorded there: the model rule uses the model's shape subjects only, not all of `isShapeChange`. That function also counts every `rdf:first`, `rdf:rest`, `rdfs:subClassOf` and `owl:imports` triple, which would refuse an RDF list in plain data, and only while a model happens to be cached. The rule is now the ADR's: an `sh:` term, or a subject the cached model knows.
- The model exists only with `SHACL_INCREMENTAL_VALIDATION=true` and only after a full validation; without it, the lexical rule applies alone.
