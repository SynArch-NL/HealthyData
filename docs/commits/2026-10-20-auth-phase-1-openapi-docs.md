# OpenAPI security and documentation of authentication (authentication phase 1, step 6)

## Summary

Step 6 of phase 1 of the authentication plan: the OpenAPI document describes the client credential and the scope of every operation, and the documentation describes the new contract, the client configuration, TLS, the development stack's client and the deprecated token. The deprecation warning for `TRIPLE_MUTATION_TOKEN` at startup came with the first commit of this pull request (`configurationWarnings`).

## Changes included

- OpenAPI (`src/app.setup.ts`, `src/auth/openapi-security.ts` new, `src/auth/require-scopes.decorator.ts`): the `bearer` security scheme (`http`, `bearer`, format `<clientId>.<secret>`); on every operation except `/health` the security requirement, the `401` and `403` responses, the optional `x-on-behalf-of` header, an `x-required-scopes` extension and a sentence naming the scopes (and `shapes:write` for writes) in the description; the `x-triple-mutation-token` header of `POST /triples/transaction` optional and `deprecated`. `GET /docs` and `GET /docs/openapi.json` stay public.
- `docs/api/api-layer.md`: section "Authentication, scopes and TLS" under "Cross-cutting Behavior" with the transport, the credential and `AUTH_CLIENTS`, the scope table and the shape rule, the exact `401`, `403` and `400` answers, `x-on-behalf-of`, the audit line and PostgreSQL attribution, `/health`, and the deprecated token; the route table with a scope column; the request flow with the guard; the transaction section without the token; `401`/`403` in the status table; the OpenAPI security.
- `README.md`: section "Authentication, scopes and TLS" (scopes, creating a client and its hash, rotation, `AUTH_DISABLED`, the TLS variables, `/health`, the deprecated token); the stack on HTTPS with the exported root, the development client `hd-dev` and its development-only secret, `HD_AUTH_CLIENTS`; `curl` examples with `--cacert` and the bearer credential; `npm run dev` with `TLS_MODE=off`; the test helper.
- `AGENTS.md`: authentication and TLS in the architecture (every route `@Public()` or `@RequireScopes()`, the route table test, the request context, attribution, audit), the test client in the test notes, the stack's HTTPS URL.
- `postman/`: `https://localhost:3000`, collection-level bearer authentication with `{{clientCredential}}` (the development client), `Health` and `OpenAPI` without credentials.
- `docs/architecture/authentication-implementation-plan.md`: OpenAPI as built.
- `tests/auth/openapi-security.spec.ts` (new): the document is public and has the scheme, the security requirement, the responses and the header on all 13 protected operations, the scope sentences, and the deprecated header.

## Verification

- `npm run typecheck`, `npm run build`; `npx vitest run tests` against a disposable PostgreSQL 16 container: 41 files, 282 tests pass.
- HD's development stack (`-p hd-phase1`): `GET /docs/openapi.json` and `GET /docs` answer `200` over HTTPS without credentials; the document has the `bearer` scheme and the deprecated, optional `x-triple-mutation-token` header.

## Remarks

- Contract change for consumers with an OpenAPI snapshot (coordination rule 3): the security scheme and requirements, the `x-on-behalf-of` header parameter, `401`/`403` responses, the `x-required-scopes` extension, longer descriptions, and the token header no longer required but deprecated.
- `@nestjs/swagger`'s `addBearerAuth` defaults to `bearerFormat: JWT`; it is set explicitly, because the credential is not a JWT.
