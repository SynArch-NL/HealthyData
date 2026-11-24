# Every request gets HD's authentication, error payload and log line

## Summary

Issue [#127](https://github.com/SynArch-NL/HealthyData/issues/127). Two kinds of requests never reached HD's hooks or guard.

- **A path with an invalid percent-encoding** (`GET /triples/%zz`): Fastify's router answered it before any hook, so it got Fastify's own payload with the caller's path in `message`, no `WWW-Authenticate`, and no log line.
- **`GET /docs-yaml`**, which the Swagger module served by default: it was documented nowhere, needed a credential but no scope, and the route table test did not see it.

Now Fastify's `frameworkErrors` hands such a router error to HD:
- without credentials it gets the hook's `401` and its refusal line;
- with them it gets HD's error payload, with the status text as `message`, and the warning line of a request Fastify refused.

The Swagger module serves only the UI and the JSON document, so `/docs-yaml` answers `404`. The route table test is built from the routes that the modules and `configureHttpApp` register on Fastify, so a route added outside a controller fails it until it is listed.

## Changes included

- `src/http-adapter.ts`: `frameworkErrors`, `setRouterErrorHandler` and `routerErrorPayload`. A handler that throws is caught and answered with a 500, because Fastify calls it outside any try/catch. The comment on the raised `maxParamLength` gives its reason now: an authenticated request with a long parameter reaches its route.
- `src/auth/pre-parsing-authentication.ts`: sets the handler. It and the `onRequest` hook share one method for the start of authentication (`Connection: close` on an expired certificate, the `certificate-ignored` line), so the existing mTLS tests cover both.
- `src/common/filters/all-exceptions.filter.ts`: `logRefusedRequest`, the one warning line for a request Fastify refused.
- `src/app.setup.ts`: `raw: ['json']`.
- Tests:
  - `tests/auth/pre-parsing-authentication.spec.ts`: an undecodable path without and with a credential, next to the test of the raised parameter limit (renamed for what it now guards).
  - `tests/auth/openapi-security.spec.ts`: `/docs-yaml` answers `404`, and `401` without a credential.
  - `tests/auth/route-scopes.spec.ts`: every route the modules and `configureHttpApp` register is a controller route of the table, with its scope, or a listed document route under the public `/docs`. A HEAD route counts unless Fastify added it for a GET.
- `AGENTS.md` (the rule's check and the authentication section), `docs/api/api-layer.md` (the filter's log lines, and the requests Node itself refuses).

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16.
- Without `frameworkErrors` the new test of the undecodable path fails; without `raw: ['json']` the `/docs-yaml` test and the route table test fail.
- Own review: two reviewers (correctness and security; tests and documentation), then a reviewer who tried to refute every finding. No P0 to P2. These P3 findings stood and are fixed:
  - the certificate branches of the router handler copied the hook's and were untested;
  - a throw in the handler would have ended the process;
  - the reason given for the raised `maxParamLength` was out of date;
  - a sentence in `docs/api/api-layer.md` read as if HD answered a router error with Fastify's text;
  - the route test dropped every HEAD route, and its wording claimed more than it sees;
  - `DOCUMENT_ROUTES` named no source.

## Remarks

- The query string in the logged route is #104, out of scope here.
- A request that Node's HTTP parser refuses (a malformed request line, a raw control or non-ASCII byte in the path, headers above Node's limit) never becomes a request HD sees. Node and Fastify answer it with their own `400` or `431`, without `WWW-Authenticate` or a log line; nothing is authenticated, routed or echoed. `docs/api/api-layer.md` says so.
- A route that `src/main.ts` or `createHttpAdapter` registered would not be seen by the route test, because Fastify runs `onRoute` when a route is added; neither registers one.
