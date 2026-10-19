# Authentication and authorization: ADR and implementation plan

## Summary

Documentation only. Records the decision on where authentication and authorization live for HealthyData and the plan to implement it.

Only `POST /triples/transaction` is protected today, by a static header; the other routes are open, and the API connects to PostgreSQL as the schema owner over a TLS connection that does not verify the server certificate. The ADR decides that HD authenticates services and enforces coarse scopes, like a database does, and that end-user authorization stays in the application API that owns the data model. One HD instance per application; no multi-tenancy within one store.

## Changes included

- `docs/architecture/adr-0001-authentication-and-authorization.md` (new): context, decision (client authentication on every route except `/health` and the OpenAPI document; the scopes `triples:read`, `triples:write`, `triples:transaction`, `shapes:write`, `validation:read`, `validation:audit`; end-user authorization in the application API; `x-on-behalf-of` for the audit trail; separate owner and runtime database roles; TLS verification), consequences and the options rejected.
- `docs/architecture/authentication-implementation-plan.md` (new): three phases. Phase 1 adds `AUTH_CLIENTS` (client id, SHA-256 secret hash, scopes) with a global guard, `Authorization: Bearer <clientId>.<secret>`, the `shapes:write` check in `TripleService`, an audit interceptor and `set_config` attribution in `DatabaseService.transaction()`, and deprecates `TRIPLE_MUTATION_TOKEN`. Phase 2 adds the `onedb_api` runtime role, `DB_SSL_MODE`/`DB_SSL_CA` and moves the development secrets out of `docker-compose.yml`. Phase 3 (optional) accepts client-credentials JWTs in the same header.
- `AGENTS.md`, `README.md`: point to the ADR from the architecture reading list and the core API boundaries section.
- Second commit, after reading the impact analyses of the consuming applications (kept in their own repositories): an empty `AUTH_CLIENTS` without `AUTH_DISABLED=true` is a startup error in every environment, instead of an API that answers `401` while `/health` is green; `secretHashes` as a list for rotation without downtime; a client id format without `.`; limits on `x-on-behalf-of` (256 printable characters, else `400`); `authentication.mode` in `/health` so a consumer can tell whether credentials are enforced; `sql/OneDB API Role.sql` idempotent so consumers can apply it from their own database init; a section "Coordination with consumers" with the rules HD commits to (compatible in both directions, merge only after confirmed readiness, contract changes announced, deprecations removed after the switch, phase 2 as a consumer change, the shared development machine, HD's own Docker files reaching no consumer) and what HD expects of a consumer, in generic terms. The ADR gains the matching consequence.

## Verification

- Documentation only; no code or configuration changed. `npm run typecheck` and `npm test` are unaffected.
- Route list in the plan checked against the controllers in `src/api/**`; the shape-change helpers named in the plan (`analyzeShapes`, `isShapeChange`) exist in `src/validation/shacl/core-read-patterns.ts`.

## Remarks

- The ADR has status `proposed` until the first phase lands; the merge of this pull request accepts the direction, the first implementation pull request sets the status to `accepted`.
- The plan assumes one HD instance per application. If a shared store ever becomes a requirement, the ADR names IRI-namespace scopes per client as the extension point and its limits.
