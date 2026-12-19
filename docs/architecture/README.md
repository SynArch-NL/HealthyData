# Decisions

The one entry point for the decisions of this repository. A new decision that touches the architecture, a contract, security or the long-term direction becomes an ADR. Any other decision is a row in the second table, with a link to where it is worked out. Decisions from before this index stay where they were recorded and are rows in the second table; they are not rewritten as ADRs. An open decision is an issue with the label `waiting-for-user`; the pull request that settles it records the outcome here. Working agreements are in [AGENTS.md](../../AGENTS.md).

## Architecture decision records

| ADR | Decision | Status |
| --- | --- | --- |
| [ADR 0001](adr-0001-authentication-and-authorization.md) | Authentication, authorization and transport security | accepted (2026-10-19; decision 4 amended 2026-11-24) |
| [ADR 0002](adr-0002-one-table-per-rdf-term-kind.md) | One typed value table per RDF term kind | accepted (2026-10-26) |
| [ADR 0003](adr-0003-postgresql-message-in-logs.md) | PostgreSQL's message stays in HD's logs | accepted (2026-11-14) |
| [ADR 0004](adr-0004-refuse-disjoint-qualified-value-shapes.md) | HD refuses `sh:qualifiedValueShapesDisjoint true` until the engine counts it correctly | accepted (2026-11-15) |
| [ADR 0005](adr-0005-blank-nodes-of-the-shapes-only.md) | The validator turns only the RDF lists and paths of the shapes into blank nodes | accepted (2026-11-24) |
| [ADR 0006](adr-0006-deviations-from-shacl-core.md) | HD refuses where the engine's verdict on SHACL Core is wrong or costly, and lists the other deviations | accepted (2026-11-25; amended the same day for nested property paths, #116, and on 2026-12-17 for `sh:pattern` on a blank node, #221, for HD's own checks of `sh:in` and `sh:languageIn`, #220, and for the text by which the engine tells validations apart, #222) |
| [ADR 0007](adr-0007-agpl-3-0-only.md) | HD is licensed under the AGPL, version 3 only | accepted (2026-12-14) |
| [ADR 0008](adr-0008-values-are-erased-by-the-database-owner.md) | Values are erased by the database owner, and HD's role has only the privileges of its statements | accepted (2026-11-24; built 2026-12-18) |
| [ADR 0009](adr-0009-subjects-and-predicates-are-iris.md) | Subjects and predicates are IRIs, and an IRI follows the IRI grammar; an `xsd:anyURI` literal may be relative | accepted (2026-11-24, completed 2026-12-18; built 2026-12-19) |
| [ADR 0010](adr-0010-reference-production-image.md) | HD ships a reference production image, which its Docker stack runs: the build under `NODE_ENV=production`, as an unprivileged user, without the seed | accepted (2026-11-24; completed 2026-12-18; built 2026-12-19; decision 3 amended 2026-12-19) |
| [ADR 0011](adr-0011-fail-closed-without-node-env.md) | HD runs as production unless `NODE_ENV` is `development` or `test`, and loads `.env` only in `npm run dev` and `npm run seed` | accepted (2026-11-24; completed 2026-12-18; built 2026-12-19) |

## Other decisions and decision sections

| Decision | Where |
| --- | --- |
| The choices of the authentication work: transport, service identity, certificate authority, and what was not chosen | [Authentication plan, "Summary of the decisions"](authentication-implementation-plan.md#summary-of-the-decisions) |
| `rdfs:subClassOf` is not a shape change for the `shapes:write` check | [Authentication plan, "`shapes:write`"](authentication-implementation-plan.md#shapeswrite) |
| An identity provider is designed as an optional mode per environment, not built; the certificate method stays the fallback. It is built when an environment chooses to authenticate HD's callers through an identity provider, with the provider notes checked again then; until then the client certificate method stands (2026-11-14) | [Authentication plan, "Phase 3 (optional): identity provider"](authentication-implementation-plan.md#phase-3-optional-identity-provider) |
| The CA's certificate policy applies per CA, not per requester; in the Compose stacks this limitation stays as described | [Authentication plan, "1b.2 Clients of HD with client certificates"](authentication-implementation-plan.md#1b2-clients-of-hd-with-client-certificates) |
| HD, PostgreSQL and the application API are treated as separate hosts in production, and the Docker stacks are laid out as if they were | [Authentication plan, "Production: HD and PostgreSQL on different hosts"](authentication-implementation-plan.md#production-hd-and-postgresql-on-different-hosts) and ["Stacks as if on separate hosts"](authentication-implementation-plan.md#stacks-as-if-on-separate-hosts) |
| How changes that affect consumers are rolled out; deprecations last until the consumers have switched | [Authentication plan, "Coordination with consumers"](authentication-implementation-plan.md#coordination-with-consumers) |
| What the authentication work leaves out, among which end-user authorization, per-tenant isolation, hardware-bound keys and rate limiting per client | [Authentication plan, "Out of scope"](authentication-implementation-plan.md#out-of-scope) |
| `TRIPLE_MUTATION_TOKEN` and the `x-triple-mutation-token` header are removed (2026-10-22) | [Commit note](../commits/2026-10-22-remove-mutation-token.md) |
| `DB_SSL` is removed in favour of `DB_SSL_MODE` (2026-10-23) | [Commit note](../commits/2026-10-23-remove-db-ssl.md) |
| What belongs in the core API and what falls outside it | [Core API boundaries, "What explicitly falls outside the core API"](core-api-boundaries.md#what-explicitly-falls-outside-the-core-api) |
| Integrity between `valueList` and the `dt*` tables stays a runtime responsibility, with no extra tables to normalize it | [Core API boundaries, "What the core API explicitly does not solve"](core-api-boundaries.md#what-the-core-api-explicitly-does-not-solve) |
| The project's principles and what is out of scope | [README, "Principles"](../../README.md#principles) and ["Out of scope"](../../README.md#out-of-scope) |
| The legacy JSON shape routes stay for existing clients, on the SHACL Core engine | [README, "Legacy JSON shape adapters"](../../README.md#legacy-json-shape-adapters) |
| Incremental validation is optional and off by default, and falls back to a full validation | [Incremental SHACL validation, "When to validate in full after all"](incremental-validation.md#when-to-validate-in-full-after-all) |
| The size limits of `rdf-validation`'s `xsd:hexBinary`, `xsd:base64Binary` and `xsd:string` checks are fixed upstream, filed by the owner, rather than worked around in HD; HD pins `rdf-validation` 0.1.3, the release with the fixes (2026-11-14, #97) | [Commit note](../commits/2026-12-05-rdf-validation-0-1-3.md) |
| A validation result does not return the value that failed; a report holds at most `SHACL_MAX_REPORT_RESULTS` results and marks a cut report `truncated`; no `503` of the validation layer is retryable, except a validation whose worker was stopped from outside (2026-12-15, #129) | [API layer, "Validation reports"](../api/api-layer.md#validation-reports) |
| `@swc/core` stays pinned to 1.16.2 | [Commit note](../commits/2026-10-11-dto-validation-in-tests.md) |
| Writes, dry runs and audits wait for the validation lock in a queue in the process, without a database connection, and every wait of a request has a limit; an audit holds the validation lock for its whole validation rather than reading a snapshot (2026-11-24); the legacy subject validations are audits in this sense, which bounds the wait in the validator's queue rather than giving it a limit of its own (2026-12-15, #165) | [README, "Limits on waiting"](../../README.md#limits-on-waiting) |
| An uncaught exception ends HD's process (Node's default) and a supervisor restarts it; a lost database connection of a transaction is not one, it answers `503` (2026-11-24) | [README, "Reliability and consistency"](../../README.md#reliability-and-consistency) |
| HD stores finite floats only, and refuses a float beyond the float range with `400`; a float or double that an earlier version stored as infinity reads back as `INF` or `-INF`, the canonical XSD form, which shacl-engine compares as an infinity through rdf-literal 2.1.0 (2026-11-25) | [API layer, "Floating-point values"](../api/api-layer.md#floating-point-values) |
| HD has no performance budget: the script that measured one is removed (2026-12-17, #155) | [Commit note](../commits/2026-12-17-unused-scripts-and-configuration.md) |
| A one-time conversion leaves `sql/OneDB Postgres.sql` once every database in use has had it, and the file then refuses a database that has not (2026-12-17, #155) | [ADR 0002, "Decision"](adr-0002-one-table-per-rdf-term-kind.md#decision) |
| Biome formats the TypeScript and JavaScript at 100 characters a line, and CI checks it; a small set of lint rules follows in a pull request of its own (2026-12-18, #153) | [Commit note](../commits/2026-12-18-formatter.md) |
