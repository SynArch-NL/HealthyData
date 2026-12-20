# ADR 0001: Authentication, authorization and transport security

- Status: accepted (2026-10-19, with phase 0; decisions 2 and 4 amended 2026-11-24; context amended 2026-12-20; the context, decisions 4, 5 and 7 and a consequence marked where they no longer hold, 2026-12-20)
- Date: 2026-10-18
- Amended by: [the removal of `x-triple-mutation-token`](../commits/2026-10-22-remove-mutation-token.md) (2026-10-22, a consequence); [#125](https://github.com/SynArch-NL/HealthyData/issues/125) (2026-11-24, decision 2, `includeGraph`); [#128](https://github.com/SynArch-NL/HealthyData/issues/128) (2026-11-24, decision 4, the audit lines); [ADR 0008](adr-0008-values-are-erased-by-the-database-owner.md) (2026-12-18, decision 5, the privileges of the runtime role); [#145](https://github.com/SynArch-NL/HealthyData/issues/145) (2026-12-20, context, several processes on one database); [#147](https://github.com/SynArch-NL/HealthyData/issues/147) (2026-12-20, the context, decisions 4, 5 and 7 and a consequence, marked where they no longer hold)
- Related: `core-api-boundaries.md`, `authentication-implementation-plan.md`
- Sources consulted: OWASP API Security Top 10 2023 (API2), OWASP Microservices Security Cheat Sheet, NIST SP 800-204B, IETF RFC 8705, PostgreSQL 16 `cert` authentication, step-ca documentation

## Context

HealthyData (HD) is a generic triple store API. The data models of the applications that use it are themselves stored as triples (SHACL shapes next to the data, in one `Triples` table), so HD cannot tell a patient record from a form definition, let alone which end user may see which of them. This makes fine-grained authorization inside HD both expensive and ill-defined: there is no graph or tenant column to filter on, SHACL validates the whole store as one graph, and the meaning of a subject lives in the application above HD.

Today only `POST /triples/transaction` is protected, by the static `x-triple-mutation-token` header. All other reads and writes are open to anyone who can reach the port, over plain HTTP. The API connects to PostgreSQL with one role that owns the schema and can run DDL, with a password, over an optional TLS connection that does not verify the server certificate. In production HD, PostgreSQL and the application API may run on different hosts, so the network between them cannot be assumed private.

*Amended 2026-12-20:* the paragraph above is the state of 2026-10-18; the phases of the [implementation plan](authentication-implementation-plan.md) have replaced the state it describes. Its last sentence still holds.

Two constraints shape the decision:

- The storage model is fixed. No new tables, so no ACL table, and no column to carry a tenant or graph.
- HD is deployed as **one instance (and one database) per application**. Multi-tenancy within one store is not a goal.
  - *Amended 2026-12-20:* one HD deployment and one database per application. The deployment may run several HD processes on that database (#145; [Incremental SHACL validation, "Several HD processes on one database"](incremental-validation.md#several-hd-processes-on-one-database)).

## Decision

HD behaves like a database towards its callers: it authenticates **services**, enforces **coarse scopes**, keeps an **audit trail**, and leaves the authorization of **end users** to the application API that owns the data model.

1. **Every endpoint except `/health` and the OpenAPI document requires an authenticated client.** Clients are services (the application API, a deployment pipeline, an audit tool), never people. Credentials are configured per client with a client id, a hashed secret and a set of scopes.
2. **Scopes are the only authorization HD performs.** They name operations on the generic contracts, not domain concepts:
   - `triples:read`: all `GET /triples*` routes and `POST /triples/subjects/search`
   - `triples:write`: `POST /triples` and `POST /triples/batch`
   - `triples:transaction`: `POST /triples/transaction`
   - `shapes:write`: additionally required for any write that creates or deletes a SHACL shape triple
   - `validation:read`: `GET /validation/capabilities` and `GET /validation/subjects/:id/shapes`; with `includeGraph=true` that route returns the subject's triples too, so it needs `triples:read` as well (2026-11-24, #125)
   - `validation:audit`: the `POST /validation/*` routes
   
   `shapes:write` is the one scope that only the storage layer can enforce meaningfully: whether a service may change the data model that every write is validated against. The check looks at SHACL terms and the stored shapes (a term in the `sh:` namespace, or a subject that is part of the stored shapes; the plan's section [`shapes:write`](authentication-implementation-plan.md#shapeswrite) has the rule as built) and needs no domain knowledge.
3. **End-user authentication and authorization belong to the application API.** It verifies the end user against its identity provider, decides on the level of its own domain model ("a practitioner may read the records of their own patients"), and only then translates the use case into triple operations against HD with its service credential. The data that drives those decisions (relations, memberships) is ordinary application data and may be stored in HD as triples; HD does not interpret it. HD is never exposed to end users or browsers directly.
4. **The application API passes the end user through for auditing only.** An optional `x-on-behalf-of` header carries an opaque user identifier. HD logs it with the client id, route, outcome and triple counts, and forwards it to PostgreSQL as a session setting, so that every mutation stays attributable to a person without HD knowing roles.
   - *Amended 2026-11-24:* the audit lines go to a logger of their own, which every `LOG_LEVEL` writes. A write's line says whether the write committed. Every line names the peer address: the TCP peer of the connection as HD sees it, taken when the request arrives. The caller is a service, so when nothing forwards in between (a container runtime's published port, NAT or a load balancer is that hop) it is the calling host, which shows where a credential was used from.
   - *Amended 2026-12-20:* not a session setting: each transaction of a request sets `hd.on_behalf_of`, with `hd.client` and `application_name`, local to the transaction, so that a pooled connection carries nothing over to the next request ([API layer, "Authentication, scopes and TLS"](../api/api-layer.md#authentication-scopes-and-tls)).
5. **The database connection follows the same principle.** The API connects as a runtime role that may only read and modify rows of the 16 OneDB tables; schema application runs under a separate owner role in the database init or the deployment pipeline. Secrets come from the environment or a secret store, not from files in the repository.
   - *Amended 2026-12-20:* the runtime role, `onedb_api`, has privileges on every table of the schema, which has more than 16 tables, and since [ADR 0008](adr-0008-values-are-erased-by-the-database-owner.md) it reads every table, adds rows to every table but `dataTypes` and deletes triples, and nothing else; the owner role is `onedb_owner`.
6. **TLS is mandatory and HD terminates it itself.** HD listens on HTTPS with a certificate from the environment's CA; a plain-HTTP listener exists only outside production, for local development and the test suites. The connection to PostgreSQL uses TLS with full verification of the server certificate (`verify-full`). This holds inside a Docker stack on one host as well: the configuration is the same everywhere, and the stacks exercise the production path.
7. **Service identity moves to mutual TLS.** Phase 1 uses bearer secrets because they are quick to roll out to the consumers; from phase 1b a client is identified by a client certificate whose CN is its client id, first for HD's own connection to PostgreSQL (`cert` authentication, no database password), then for the callers of HD. Both credential types are expressed in the same client configuration, so the switch is per client and needs no redesign. Scopes stay the authorization model under both.
   - *Amended 2026-12-20:* HD matches the CN of a caller's certificate with the `certificateSubject` of its entry in `AUTH_CLIENTS`, by convention its client id; the CN of HD's own certificate for PostgreSQL is the database role it connects as.
8. **Certificates come from one step-ca per environment, live 24 hours and are renewed automatically.** Short lifetimes replace revocation lists; the root key is kept offline in production; every host runs NTP. The CA is an infrastructure component of each environment's stack or host set, documented once in `docs/operations/pki.md` and copied by the consumers.
9. **Hardware-bound keys (TPM, HSM) are not in scope now.** The client-certificate path is the extension point for devices in the field when a concrete scenario arrives.

The decision applies to this repository and to every application API that connects to it. It makes explicit the division of labour that already exists between an application and PostgreSQL.

## Consequences

- HD stays generic. No role, user, tenant or domain concept enters the core API, in line with `core-api-boundaries.md`.
- A leaked service credential is limited to the scopes of that client. The application API's credential cannot change shapes when the deployment pipeline holds `shapes:write`, and a compromised API process cannot alter the database schema.
- Every application that connects to HD must implement end-user authentication and authorization itself and must not proxy HD routes to clients unchanged. This is a hard requirement for consumers, to be stated in their architecture documentation.
- Isolation between applications is achieved by separate HD instances and databases, not by access rules inside one store. Sharing one store between applications is out of scope; if it ever becomes a requirement, IRI-namespace scopes per client (option C below) are the extension point, with the explicit caveat that they provide soft isolation only.
- `TRIPLE_MUTATION_TOKEN` is replaced by the `triples:transaction` scope. A deprecation period keeps the header working next to client credentials.
  - *Amended 2026-12-20:* the deprecation period ended on 2026-10-22. The header grants nothing, and a non-empty `TRIPLE_MUTATION_TOKEN` stops HD at startup ([decision index](README.md)).
- Every environment gets a certificate authority and a renewal companion per certificate-holding process before anything else can be rolled out (phase 0 of the plan). This is the operational cost of the decision; it is paid once per environment and buys an identity mechanism that works the same for containers on one host, for hosts on a network and, later, for devices.
- HD's own URL becomes `https://`; every caller must trust the environment's root certificate, and health checks verify the certificate instead of skipping verification.
- The database password disappears in favour of a client certificate; the remaining secrets are the CA provisioner password and the bootstrap superuser password.
- Existing deployments must configure at least one client before upgrading; in production the API refuses to start without one.
- Tests and local Docker stacks need a configured test client or an explicit development-only switch that disables authentication with a logged warning.
- An environment may add an identity provider (the plan's optional phase 3): access tokens are then accepted only together with the client certificate of the same client, and scopes stay capped by `AUTH_CLIENTS`, but the provider's signing keys become a trust anchor and the provider part of HD's availability for its token callers. The certificate method stays complete as the fallback.
- Consumers follow HD's `main` closely (their CI and stacks build it), so every enforcing change is coordinated with all known consumers before it merges, and deprecations are removed only after they have switched. The rules are in the implementation plan; the consumers' own plans live in their repositories.

## Options considered

- **A. Pure access layer, no authorization in HD.** Only the network protects HD. Rejected: no identity of the caller, no least privilege, no audit trail; a single credential grants everything.
- **B. Service authentication plus coarse scopes in HD (chosen).** The model of PostgreSQL, Fuseki, GraphDB and most database services.
- **C. B plus IRI-namespace rights per client.** Would allow several applications in one store with soft isolation. Not needed with one instance per application; kept as the documented extension point.
- **D. Fine-grained authorization inside HD** (ACL triples in a meta namespace, per-subject rights). Rejected: it makes HD domain-aware, pollutes the graph that SHACL validates, costs an extra read per write, and the semantics of rights on a triple store (subject, predicate, derived information) are notoriously hard to get right.
- **PostgreSQL row-level security or a database role per end user.** Rejected: `Triples` has no column that an RLS policy could filter on meaningfully, and per-user roles break connection pooling while moving authorization back into storage.
- **Plain HTTP inside a Docker stack, TLS only at a reverse proxy.** Rejected: HD, PostgreSQL and the application API may run on different hosts in production, consumer stacks publish ports on the host network, and a configuration that differs between the stacks and production is a configuration that is not tested.
- **Bearer secrets as the permanent service identity.** Rejected as the end state, kept as phase 1: a bearer credential can leak through logs, URLs and error messages and must be rotated by hand; a short-lived client certificate from a CA rotates itself and leaves no credential to steal from a request. Standards guidance (OWASP Microservices Security Cheat Sheet, NIST SP 800-204B, RFC 8705) points the same way for service-to-service traffic.
- **Service mesh or SPIFFE/SPIRE for workload identity.** Rejected for this scale: both are built for Kubernetes, and step-ca with sidecars or systemd timers gives the same short-lived certificates with far less machinery.
- **CRL/OCSP revocation.** Rejected: 24-hour certificates plus `step ca revoke` (which blocks renewal) give passive revocation within a day without distribution infrastructure.
- **Hardware-bound keys now.** Deferred: valuable for devices, no device scenario yet.
