# OpenAPI: success responses of the scoped routes without an explicit one

## Summary

WebArchi's readiness run against this branch found that three operations lost their success response in the OpenAPI document: `POST /triples/transaction`, `GET /validation/capabilities` and `POST /validation/dataset`. On `main` they had Nest's implicit `200`; `@RequireScopes` declares `401` and `403`, and once an operation declares any response, `@nestjs/swagger` no longer adds the implicit one. The other scoped routes declare their success response explicitly and were not affected. A consumer that generates a client or keeps a contract snapshot from the document would have lost the success type of these routes.

## Changes included

- `src/api/triples/triple-transaction.controller.ts`, `src/api/validation/validation.controller.ts`: `@ApiOkResponse` with a description on the three operations.
- `tests/auth/openapi-security.spec.ts`: every protected operation must declare a `2xx` response, next to `401` and `403`.

## Verification

- `npx vitest run tests/auth/openapi-security.spec.ts`: with the controllers of the previous commit, the new assertion fails on `post /triples/transaction has a success response`; with this change, 4 of 4 pass.
- `npm run typecheck`, `npm run build`; `npx vitest run tests/auth` (the PostgreSQL suites need a database and run in CI).

## Remarks

- The document changes for these three operations only: `200` with a description, as on `main` plus the description. WebArchi regenerates its contract snapshot from the branch head (W4).
