# Review fixes for authentication phase 1: shapes under the lock, development secret, hardening

## Summary

A review of the phase 1 branch found a gap in the `shapes:write` check and several smaller issues. The important one: the second half of the shape rule depended on the shape model that only incremental validation caches, so in the default configuration a client without `shapes:write` could change a shape without using a SHACL term, for example by appending a value to the list of `sh:in`. The check now asks the store, under the validation lock, whether a changed subject is part of the stored shapes.

## Changes included

- `shapes:write` (`src/infrastructure/onedb-triples/triple.service.ts`, `src/validation/shacl/core-dataset.ts`, `core-read-patterns.ts`, `core-validation.service.ts`):
  - `CoreDatasetRepository.touchesStoredShapes(executor, subjects, listSubjects)`: one query that tells whether a subject has a stored SHACL predicate or SHACL IRI object, or is a node of an RDF list hanging from a list-valued SHACL parameter (`sh:in`, `sh:and`, `sh:or`, `sh:xone`, `sh:languageIn`, `sh:ignoredProperties`, `sh:path`, `sh:alternativePath`), found back over `rdf:rest` with a recursive CTE on the indexed `Triples` columns. Classes and properties that a shape names, and RDF lists in data, do not count.
  - `assertShapeScope` runs inside each write's transaction, right after the validation lock and before anything is written (single write, all-or-nothing batch, each best-effort item, transaction including dry run); a best-effort batch is also checked as a whole before its first item. `mutateTriples` judges deletions by the triples it reads under the lock anyway, which removes the extra read before the transaction.
  - `containsShapeTriples` is the lexical rule only; `listNodeSubjects` names the list nodes of a change; `cachedShapeModel()` is gone.
- Production refuses the development client: `parseEnv` refuses an `AUTH_CLIENTS` entry with the hash of `hd-dev`'s public secret when `NODE_ENV=production` (`DEVELOPMENT_SECRET_HASH` in `src/auth/auth.config.ts`).
- `x-on-behalf-of`: besides control characters, format characters (soft hyphen, bidirectional overrides) and line and paragraph separators answer `400`, so a value cannot split or disguise an audit line.
- The audit line records the status the exception filter answers (`resolveStatusCode`, now exported), also for errors that are not `HttpException`s.
- `TlsContextService.reload` compares a hash of the files with the served certificate first and parses only changed content; the 10-second check costs two small file reads.
- CI `tls-smoke`: removes `hd-ci-*` stacks that an interrupted run left behind before it starts its own, as they would hold the `net-db` subnet.
- Tests: the test clients' secrets are generated per run instead of fixed strings; `tests/auth/shape-scope.spec.ts` rewritten for the check under the lock; `tests/auth.e2e-spec.ts` covers the stored shapes against PostgreSQL (a value appended to a list of `sh:in`, a comment on a list node and a label on a property shape refused without `shapes:write`; a data list, the shape's path property and target class accepted); `tests/auth/auth-config.spec.ts` the production refusal; `tests/auth/client-auth.guard.spec.ts` the new `x-on-behalf-of` refusals.
- `docs/architecture/authentication-implementation-plan.md` (the `shapes:write` section as built, with why it differs from the planned cached-model rule), `docs/api/api-layer.md`, `README.md`, `AGENTS.md`.

## Verification

- `npm run typecheck`, `npm run build`; `npx vitest run tests` against a disposable PostgreSQL 16 container: 41 files, 284 tests pass.
- HD's development stack (`-p hd-phase1`, running this branch): with a shape whose property has `sh:in` over a stored list, the write client without `shapes:write` gets `403 shapes:write scope required` for `rdfs:comment` on the list node, and `201` for an RDF list of its own data.

## Remarks

- The check costs one query per write of a client without `shapes:write`, under the lock that serializes writes anyway; clients with the scope and calls outside a request skip it.
- The certificate and key are still read twice at startup (by `createHttpAdapter` and by `TlsContextService`), which `attach` reconciles before `listen`; left as is.
- The documented development secret stays in the README, the Postman environment and as the default credential of `npm run smoke:tls`: it is the development stack's, and production refuses it.
