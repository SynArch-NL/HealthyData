# Codex review of authentication phase 1: term kind of stored shape objects, audit of writes refused before the guard

## Summary

Two findings of a Codex review of pull request #34. The stored-shape check matched only the shared `dtString` value of an object, so an accepted literal such as `"http://www.w3.org/ns/shacl#NodeShape"` made its subject look like a shape and locked it for every client without `shapes:write`. And an authenticated write that Fastify answered before the guard and the audit interceptor ran (a body it cannot parse, a body above the limit) left no audit line.

## Changes included

- `src/validation/shacl/core-dataset.ts` (`touchesStoredShapes`): an object with a SHACL IRI value counts only when it is an IRI, not when the annotation `<urn:healthydata:onedb:meta:triple:<id>:object> <…:rdf-term-kind> <…:rdf-term-kind:literal>` marks it as a literal (IRIs and string literals share `dtString`; HD writes that annotation for every literal that looks like an IRI). The annotation is looked up by equality on `dtString`, through its hash index, for the few candidate triples only.
- Audit of writes refused before the guard:
  - `src/auth/pre-parsing-authentication.ts`: the `onRequest` hook keeps the client it authenticated (with a valid `x-on-behalf-of`) on the request; an `onResponse` hook writes the audit line for a request to a write route (or any scoped route with `AUDIT_LOG_READS=true`) that has no line yet, with the status Fastify answered and the elapsed time.
  - `src/auth/require-scopes.decorator.ts`: `@RequireScopes()` also puts the scopes into the Fastify route config, where the hook reads them.
  - `src/auth/audit.interceptor.ts`, `src/auth/client-authenticator.ts`, `src/auth/request-context.ts`: one shared writer of the line (`writeAuditLine`), and a marker per request that the interceptor and every refusal set, so no request gets two lines.
- Tests:
  - `tests/auth.e2e-spec.ts`: a literal `"http://www.w3.org/ns/shacl#NodeShape"` written by a client without `shapes:write`, then an ordinary write and a transaction that deletes it, all accepted; the IRI `sh:NodeShape` as object still makes the subject a shape (`403`). A malformed batch with a valid bearer gives exactly one audit line through the real controllers.
  - `tests/auth/pre-parsing-authentication.spec.ts`: with a valid bearer, malformed JSON (`400`) and a body above the limit (`413`) each give exactly one audit line, with client and end user; a normal write exactly one; a guard refusal and a hook refusal only their refusal line; an unknown route none.
- `docs/api/api-layer.md`, `docs/architecture/authentication-implementation-plan.md`.

## Verification

- `npm run typecheck`, `npm run build`; `npx vitest run tests` (under `~/.ci-locks/smoke.lock`) against a disposable PostgreSQL 16 container: 42 files, 304 tests pass.
- Both new e2e tests fail against the previous commit (`403` instead of `201` for the write after the literal; no audit line for the malformed batch) and pass with this one.

## Remarks

- Status codes and response bodies are unchanged. A write that Fastify refuses before the guard is logged with the client the `onRequest` hook authenticated; the guard has not checked that client's scope at that point, so the line records who sent the request, not that it was allowed.
