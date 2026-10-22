# Remove the deprecated mutation token

## Summary

Phase 1 of the authentication plan kept `TRIPLE_MUTATION_TOKEN` and the `x-triple-mutation-token` header as a deprecation: while the variable was set, the header granted `triples:transaction` and `shapes:write` on `POST /triples/transaction`. Coordination rule 4 of the plan removes a deprecation in its own pull request once every known consumer has confirmed it no longer uses it. This commit removes the token completely: only client credentials (`AUTH_CLIENTS`) authenticate. A non-empty `TRIPLE_MUTATION_TOKEN` now stops HD at startup, so a forgotten value fails in the log instead of silently granting nothing.

## Changes included

- **Configuration** (`src/validation/env.schema.ts`, `.env.example`): `TRIPLE_MUTATION_TOKEN` leaves the schema and `.env.example`, and so do its two startup warnings (deprecated, shorter than 32 characters). `parseEnv` refuses a non-empty value in every environment through the usual path: `Invalid environment configuration: TRIPLE_MUTATION_TOKEN: removed: the x-triple-mutation-token header no longer authenticates anything. Give the caller a client in AUTH_CLIENTS with the triples:transaction scope (and shapes:write to change shapes), and unset TRIPLE_MUTATION_TOKEN`, joined with any other issue into one message. An empty value, as in copies of the old `.env.example`, is accepted. The refusal is a table (`REMOVED_VARIABLES`), ready for the next removed variable.
- **Authentication** (`src/auth/client-authenticator.ts`, `client-auth.guard.ts`, `pre-parsing-authentication.ts`): `ClientAuthenticator.authenticate(headers)` no longer takes the route's token flag; a bearer credential or `AUTH_DISABLED` decides, so the `onRequest` hook and the guard reach the same verdict. The token path, its scopes and its comparison are gone, and with them `safeEqual` in `client-credentials.ts`, which only the token used.
- **Decorator, request context, audit** (`require-scopes.decorator.ts`, `request-context.ts`, `audit.interceptor.ts`): `@AcceptsMutationToken()` and its metadata key, the credential type `mutation-token`, `RequestClient.mutationToken` and the `mutationToken` field of the audit line are removed.
- **Reserved client id** (`auth.config.ts`): `triple-mutation-token` stays in `RESERVED_CLIENT_IDS`, now as `REMOVED_MUTATION_TOKEN_CLIENT_ID` (module-private). Audit lines written before the removal name the token with it; a configured client with that id would make them ambiguous.
- **OpenAPI** (`triple-transaction.controller.ts`, `openapi-security.ts`): the `x-triple-mutation-token` header parameter leaves `POST /triples/transaction`, and `documentAuthentication` no longer marks it deprecated. The only header parameter of the operation is `x-on-behalf-of`.
- **Tests**:
  - `tests/auth/auth-config.spec.ts`: a non-empty `TRIPLE_MUTATION_TOKEN` (long, short, a space) is refused in development, test and production with the exact message; next to another issue both appear in one message; an empty value is accepted, absent from the parsed config and gives no warning. The warnings test no longer expects the token warnings; the reserved-id test explains why `triple-mutation-token` stays.
  - `tests/auth/client-auth.guard.spec.ts`: the header alone answers the same `401` (with `WWW-Authenticate: Bearer`) on the transaction route and on another write route; next to a bearer credential it adds no scope (`403 triples:transaction scope required`, and the client's scopes unchanged on a read).
  - `tests/auth/pre-parsing-authentication.spec.ts`: the header alone is refused by the hook with the `401` body, for broken and for valid JSON, without parsing the body. The comparison of the hook's and the guard's `401` body now starts the app once without the hook, since no credential passes the hook and fails the guard any more.
  - `tests/core-transaction.e2e-spec.ts`: on the real `POST /triples/transaction`, `x-triple-mutation-token` alone answers `401` with `WWW-Authenticate: Bearer`; the suite and `core-incremental*.e2e-spec.ts` use the test client's bearer credential only.
  - `tests/auth/openapi-security.spec.ts`: the transaction operation lists only `x-on-behalf-of`, and the document does not mention `x-triple-mutation-token`. `tests/auth/route-scopes.spec.ts`: the route table without the token note. `tests/auth/client-credentials.spec.ts`: the `safeEqual` assertions removed, the length case of `matchSecret` kept.
  - `tests/auth/test-client.helper.ts`: `configureTestAuthEnv` drops a `TRIPLE_MUTATION_TOKEN` from `.env`, as it already overrides `TLS_MODE` and `AUTH_DISABLED`, so a stale value in a developer's `.env` does not break the e2e suites.
- **Documentation**: `docs/api/api-layer.md` (the transaction section, the configuration paragraph, a "Removed" paragraph in place of "Deprecated", the OpenAPI section), `README.md`, `AGENTS.md`, and `docs/architecture/authentication-implementation-plan.md` (the variable row marked removed on 2026-10-22 with the startup refusal, the as-built notes on the hook, the guard's credential types and OpenAPI, coordination rules 3 and 4).

## Verification

- `npm run typecheck`, `npm run build`; `npx vitest run tests` against a disposable PostgreSQL 16 container: 42 files, 304 tests pass, `tests/validation/incremental-equivalence.spec.ts` and `tests/dto-validation-metadata.spec.ts` included.
- The built app (`node dist/src/main.js`, `TLS_MODE=off`, the disposable database, one client with `triples:read` and `triples:transaction`):
  - with `TRIPLE_MUTATION_TOKEN=forgotten-value`: exit code 1, logged `Invalid environment configuration: TRIPLE_MUTATION_TOKEN: removed: …`;
  - with `TRIPLE_MUTATION_TOKEN=` (empty): starts without a warning about the token; `POST /triples/transaction` with only `x-triple-mutation-token` → `401` with `WWW-Authenticate: Bearer`, the usual body and a refusal line `"reason":"missing"`; with the bearer credential → `200`; a shape insert with the bearer credential and the header → `403 shapes:write scope required`;
  - `GET /docs/openapi.json` does not mention `x-triple-mutation-token`; the transaction operation's parameters are `["x-on-behalf-of"]`.

## Remarks

- The pull request stays a draft until every known consumer has confirmed it no longer uses the token (coordination rule 4). A consumer stack that still passes a non-empty `TRIPLE_MUTATION_TOKEN` to HD will not start HD after this merges; that is the intended signal, and the reason the consumers confirm first.
- The OpenAPI document changes (coordination rule 3): the `x-triple-mutation-token` header parameter disappears from `POST /triples/transaction`. Consumers that keep a contract snapshot regenerate it on the merge day.
- A client that still sends the header next to its bearer credential keeps working: the header is ignored. Only a caller that sends nothing but the header gets `401`.
- `DB_SSL` is untouched; its replacement `DB_SSL_MODE` arrives with phase 1b, and it is removed later under the same rule.
- ADR 0001 is left as recorded: it decided the replacement of the token and a deprecation period, both of which still describe what happened.
