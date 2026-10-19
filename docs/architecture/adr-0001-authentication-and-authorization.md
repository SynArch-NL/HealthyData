# ADR 0001: Authentication and authorization boundary

- Status: proposed
- Date: 2026-10-18
- Related: `core-api-boundaries.md`, `authentication-implementation-plan.md`

## Context

HealthyData (HD) is a generic triple store API. The data models of the applications that use it are themselves stored as triples (SHACL shapes next to the data, in one `Triples` table), so HD cannot tell a patient record from a form definition, let alone which end user may see which of them. This makes fine-grained authorization inside HD both expensive and ill-defined: there is no graph or tenant column to filter on, SHACL validates the whole store as one graph, and the meaning of a subject lives in the application above HD.

Today only `POST /triples/transaction` is protected, by the static `x-triple-mutation-token` header. All other reads and writes are open to anyone who can reach the port. The API connects to PostgreSQL with one role that owns the schema and can run DDL, over an optional TLS connection that does not verify the server certificate.

Two constraints shape the decision:

- The storage model is fixed. No new tables, so no ACL table, and no column to carry a tenant or graph.
- HD is deployed as **one instance (and one database) per application**. Multi-tenancy within one store is not a goal.

## Decision

HD behaves like a database towards its callers: it authenticates **services**, enforces **coarse scopes**, keeps an **audit trail**, and leaves the authorization of **end users** to the application API that owns the data model.

1. **Every endpoint except `/health` and the OpenAPI document requires an authenticated client.** Clients are services (the application API, a deployment pipeline, an audit tool), never people. Credentials are configured per client with a client id, a hashed secret and a set of scopes.
2. **Scopes are the only authorization HD performs.** They name operations on the generic contracts, not domain concepts:
   - `triples:read`: all `GET /triples*` routes and `POST /triples/subjects/search`
   - `triples:write`: `POST /triples` and `POST /triples/batch`
   - `triples:transaction`: `POST /triples/transaction`
   - `shapes:write`: additionally required for any write that creates or deletes a SHACL shape triple
   - `validation:read`: `GET /validation/capabilities` and `GET /validation/subjects/:id/shapes`
   - `validation:audit`: the `POST /validation/*` routes
   
   `shapes:write` is the one scope that only the storage layer can enforce meaningfully: whether a service may change the data model that every write is validated against. The check is lexical (a term in the `sh:` namespace, or a subject the cached shape model knows as a shape) and needs no domain knowledge.
3. **End-user authentication and authorization belong to the application API.** It verifies the end user against its identity provider, decides on the level of its own domain model ("a practitioner may read the records of their own patients"), and only then translates the use case into triple operations against HD with its service credential. The data that drives those decisions (relations, memberships) is ordinary application data and may be stored in HD as triples; HD does not interpret it. HD is never exposed to end users or browsers directly.
4. **The application API passes the end user through for auditing only.** An optional `x-on-behalf-of` header carries an opaque user identifier. HD logs it with the client id, route, outcome and triple counts, and forwards it to PostgreSQL as a session setting, so that every mutation stays attributable to a person without HD knowing roles.
5. **The database connection follows the same principle.** The API connects as a runtime role that may only read and modify rows of the 16 OneDB tables; schema application runs under a separate owner role in the database init or the deployment pipeline. TLS to PostgreSQL verifies the server certificate when enabled. Secrets come from the environment or a secret store, not from files in the repository.

The decision applies to this repository and to every application API that connects to it. It makes explicit the division of labour that already exists between an application and PostgreSQL.

## Consequences

- HD stays generic. No role, user, tenant or domain concept enters the core API, in line with `core-api-boundaries.md`.
- A leaked service credential is limited to the scopes of that client. The application API's credential cannot change shapes when the deployment pipeline holds `shapes:write`, and a compromised API process cannot alter the database schema.
- Every application that connects to HD must implement end-user authentication and authorization itself and must not proxy HD routes to clients unchanged. This is a hard requirement for consumers, to be stated in their architecture documentation.
- Isolation between applications is achieved by separate HD instances and databases, not by access rules inside one store. Sharing one store between applications is out of scope; if it ever becomes a requirement, IRI-namespace scopes per client (option C below) are the extension point, with the explicit caveat that they provide soft isolation only.
- `TRIPLE_MUTATION_TOKEN` is replaced by the `triples:transaction` scope. A deprecation period keeps the header working next to client credentials.
- Existing deployments must configure at least one client before upgrading; in production the API refuses to start without one.
- Tests and local Docker stacks need a configured test client or an explicit development-only switch that disables authentication with a logged warning.
- Consumers follow HD's `main` closely (their CI and stacks build it), so every enforcing change is coordinated with all known consumers before it merges, and deprecations are removed only after they have switched. The rules are in the implementation plan; the consumers' own plans live in their repositories.

## Options considered

- **A. Pure access layer, no authorization in HD.** Only the network protects HD. Rejected: no identity of the caller, no least privilege, no audit trail; a single credential grants everything.
- **B. Service authentication plus coarse scopes in HD (chosen).** The model of PostgreSQL, Fuseki, GraphDB and most database services.
- **C. B plus IRI-namespace rights per client.** Would allow several applications in one store with soft isolation. Not needed with one instance per application; kept as the documented extension point.
- **D. Fine-grained authorization inside HD** (ACL triples in a meta namespace, per-subject rights). Rejected: it makes HD domain-aware, pollutes the graph that SHACL validates, costs an extra read per write, and the semantics of rights on a triple store (subject, predicate, derived information) are notoriously hard to get right.
- **PostgreSQL row-level security or a database role per end user.** Rejected: `Triples` has no column that an RLS policy could filter on meaningfully, and per-user roles break connection pooling while moving authorization back into storage.
