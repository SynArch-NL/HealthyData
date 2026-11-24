# Every request gets HD's authentication, error payload and log line

## Summary

Issue [#127](https://github.com/SynArch-NL/HealthyData/issues/127). Two kinds of requests never reached HD's hooks or guard.

- **A path with an invalid percent-encoding** (`GET /triples/%zz`): Fastify's router answered it before any hook, so it got Fastify's own payload with the caller's path in `message`, no `WWW-Authenticate`, and no log line.
- **`GET /docs-yaml`**, which the Swagger module served by default: it was documented nowhere, needed a credential but no scope, and the route table test did not see it.

Now Fastify's `frameworkErrors` hands such a router error to HD:
- without credentials it gets the hook's `401` and its refusal line;
- with them it gets HD's error payload, with the status text as `message`, and the warning line of a request Fastify refused.

The Swagger module serves only the UI and the JSON document, so `/docs-yaml` answers `404`. The route table test is built from the routes Fastify registers, so a route added outside a controller fails it until it is listed.

## Changes included

- `src/http-adapter.ts`: `frameworkErrors`, `setRouterErrorHandler` and `routerErrorPayload`.
- `src/auth/pre-parsing-authentication.ts`: sets the handler, which authenticates as the `onRequest` hook does.
- `src/common/filters/all-exceptions.filter.ts`: `logRefusedRequest`, the one warning line for a request Fastify refused.
- `src/app.setup.ts`: `raw: ['json']`.
- Tests:
  - `tests/auth/pre-parsing-authentication.spec.ts`: an undecodable path without and with a credential, next to the `414` test.
  - `tests/auth/openapi-security.spec.ts`: `/docs-yaml` answers `404`, and `401` without a credential.
  - `tests/auth/route-scopes.spec.ts`: every route Fastify serves is a controller route of the table, with its scope, or a listed document route under the public `/docs`.
- `AGENTS.md` (the rule's check and the authentication section), `docs/api/api-layer.md` (the filter's log lines).

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16.
- Without `frameworkErrors` the new test of the undecodable path fails; without `raw: ['json']` the `/docs-yaml` test and the route table test fail.

## Remarks

- The query string in the logged route is #104, out of scope here.
