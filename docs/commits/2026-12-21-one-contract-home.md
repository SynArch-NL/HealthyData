# One home for the API contract

## Summary

Issue [#148](https://github.com/SynArch-NL/HealthyData/issues/148). The README and `docs/api/api-layer.md` both described the API: the routes three times in the README, the whole authentication contract, both TLS tables and the SHACL contract, while api-layer.md called the README the compact entry point. The copies had diverged.

The owner decided on 2026-12-20:

- `docs/api/api-layer.md` is the one place of the API contract: the routes and their scopes, the input and response conventions, writes, batches and transactions, validation and its reports, the error codes and statuses, the limits a client meets, and authentication as a client sees it.
- The README is short: what HD is, setup and development, the configuration (every setting), running HD and the Docker stack, and pointers.
- AGENTS.md follows: its convention for API changes, and its references to sections that moved.

The README goes from 82 kB to 40 kB, and api-layer.md from 75 kB to 105 kB. Each document says near its top which one is the home of what. api-layer.md ends with a glossary of the names that the issue lists. The stale statements of the issue are corrected, and the two orphaned commit notes are in `docs/commits/`.

## Changes included

- **Where each section of main's README went:**

  | Section of the README | Home |
  | --- | --- |
  | Introduction, Principles, Architecture | README; the pointer paragraphs became the table "Documents". |
  | OneDB schema | [core-api-boundaries.md](../architecture/core-api-boundaries.md), "OneDB schema objects in use": the list of tables was there already; the source of truth, the write-through order and the uniqueness constraints moved there. |
  | Typed values ("Mapping", key choices) | api-layer.md, "Datatypes and their tables"; the key choices that "Triple input", "IRIs" and "Dates and times" give already are dropped. |
  | Generic triples | The routes: api-layer.md's route table and "Query input", which held them already. The body limit, the maxima and their table: api-layer.md, "Limits of a request". |
  | SHACL Core validation | api-layer.md: "Validation API" (the engine, the modes, the lock), "Storing shapes" (the refused constructs), "Limits of a validation" (the worker, the defaults, the bound on path edges). The report contract and the error codes were in "Validation reports" already. Core dumps: README, "Running HD outside the development stack". |
  | Storing shapes | api-layer.md, "Storing shapes". |
  | Legacy JSON shape adapters | api-layer.md, "Legacy JSON shape adapters", merged with its paragraph there. |
  | Limits on waiting | api-layer.md, "Limits on waiting". |
  | Reliability and consistency | README, "Running HD outside the development stack" (a lost connection, an uncaught exception); core-api-boundaries.md (the shared batch error helper, the risks of the schema); api-layer.md (a `minCount` above the `maxCount`). |
  | RDF semantics | api-layer.md, "Datatypes and their tables" (the term kinds, the supported literal datatypes); its other bullets were in api-layer.md already. |
  | Examples | api-layer.md had the same examples; the expanded output went to "Response Conventions". |
  | Authentication, scopes and TLS | The contract: api-layer.md, which held it at more length. The settings: README, "Configuration", with "Clients", "TLS" and "Database connection". |
  | Development, Running HD outside the development stack, Local Docker workflow, Generic fixtures, Quick generic API flow, Test bootstrap, Licence | README. |
  | Out of scope, Core API boundaries | core-api-boundaries.md, which lists the same at more length. |

  From api-layer.md, the database connection and the removal of `DB_SSL` went to the README ("Database connection"), the table of the scopes was dropped for the route table that gives the same, and the section "Recommended Relationship To `README.md`" is removed.
- **README, "Configuration":** one table that names every setting of `src/config/env.schema.ts` and says what it sets, or links to the section that does, with "Clients", "TLS" and "Database connection" below it. A setting that only `.env.example` described, such as `LOG_LEVEL` or `DB_POOL_MAX`, is described there now.
- **The lists of the issue's table:**
  - Storage tables: one list, in core-api-boundaries.md, compared with the schema by `npm run check:documents`. The README's lists are gone; "Generic fixtures" says what the fixtures write. The OpenAPI description (`src/app.setup.ts`) and that of `POST /triples` (`src/api/triples/triples.controller.ts`) no longer name tables.
  - What is out of scope, and the forbidden endpoint families: core-api-boundaries.md; the README keeps its "Principles". The two OpenAPI texts no longer name endpoint families (they named `/data`, the documents `/dataset`).
  - Services of the stack: one list in the README, step 3 of "Local Docker workflow", which now has `schema`, `schema-cert` and `ca-fingerprint`; checked as before.
  - Routes and scopes: api-layer.md's route table.
- **The checks moved with their lists** (`scripts/check-documents.mts`, `tests/documents.spec.ts`): the table of the typed values and the list "Supported RDF literal datatypes" are read from api-layer.md, "Datatypes and their tables". The README's list of tables is no longer checked, because it is gone; core-api-boundaries.md's still is. The commit notes are exempt from the check as before; the exemption of the two orphaned notes went with them.
- **Glossary** (api-layer.md, "Glossary"): HD, OneDB, core, client, dataset, validation, audit, transaction, mutation, "touches the shapes", `dataTypeId` and `datatypeId`, legacy, metadata.
- **The stale statements of the issue:**
  - "MVP" in the README's title: fixed. In `package.json` the description no longer says "MVP" or "EPD"; its `name` stays.
  - Changelog phrasing in the moved text ("no longer", "now"): fixed where it described a change rather than a state.
  - Annotation-era wording ("RDF metadata resolution"): gone with the README's bullet; core-api-boundaries.md names the one place that maps a stored value to its RDF term.
  - The leftover bullet in the list of stack services: fixed.
  - Two expected startup warnings where `.env.example` gives three: fixed, the development client's public secret is the third.
  - Variables described only in `.env.example`: fixed, see "Configuration".
  - The lock that SQL outside the API must take, named only in AGENTS.md: already named in the standing decisions and `erasing-values.md`; api-layer.md names it now too.
  - `core-api-boundaries.md` calls the core "storage-agnostic" while responses name tables: fixed.
  - api-layer.md puts authentication in the guard in one place and in the `onRequest` hook in another: fixed in "Request Flow": the hook answers `401` before the body is parsed, the guard `403` and the `400` of `x-on-behalf-of`.
  - The README's "Generic fixtures" listed 18 tables for fixtures that write five: fixed.
  - The README said "generic validation and shape resolution patterns": gone with the section.
  - A re-applied schema "converts existing databases": no longer true since #155; dropped.
  - ADR 0001 and the plan say "16 tables": ADR 0001 has an amendment of 2026-12-20; the plan is out of scope (#147).
  - `service: "onedb-epd-api"` in `/health`: unchanged, it is an API value.
- **Orphaned notes:** `docs/commit-summary-generic-shacl-core-validation.md` and `docs/commit-summary-http-body-limit.md` moved to `docs/commits/2026-10-05-generic-shacl-core-validation.md` and `docs/commits/2026-08-26-http-body-limit.md`, dated by the commits that added them; the decision index links the first at its new place.
- **Links and references** to the moved sections: the decision index, the standing decisions, ADR 0006, ADR 0012, `erasing-values.md`, the plan's pointer to the README, `.env.example`, AGENTS.md ("Layers", "SHACL validation" and the convention in "Conventions"), a comment in `src/validation/shacl/core-validation.service.ts` and two in the tests.

## Verification

- **Nothing gets lost.** A script split main's README and api-layer.md into 1,487 sentences (headings, list items, table cells, lines of code and the sentences of paragraphs) and looked each up in the documents of the branch, the notes excluded, with whitespace and Markdown line breaks ignored. 203 are in none: 74 rewritten, 129 dropped on purpose, none restored. 9 of the 203 moved unchanged but for the target of a rebased link. The dropped ones are duplicates of the text in its home (a heading, a list or a sentence that the home says too), the section "Recommended Relationship To `README.md`", and the stale statements above. Each was checked against its home.
- `tests/documents.spec.ts` with main's `scripts/check-documents.mts`: 4 of 38 tests fail, those that read the table, the list of literal datatypes and the lists of the README from api-layer.md and the documents of the branch; all pass with the change.
- After the review, `npm run check:documents` also checks the paths that `docs/api/api-layer.md` and `docs/architecture/core-api-boundaries.md` name, and the services that the header of `docker-compose.yml` lists. Two new tests in `tests/documents.spec.ts` show each: they fail with the check of the first commits, and pass with the change.
- The full check: `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass. `npm test`: 2,054 tests in 119 files pass after the review, and `npm run check:mutations` rejects 16 of 16 mutations.

- **Where the README and api-layer.md disagreed,** the branch keeps what the code does:
  - the `shapes:write` rule: a write that touches the shapes, as `assertShapeScope` checks (the README said one that inserts or deletes shape triples);
  - the `cursor`: decimal digits without a leading zero, as the DTO checks;
  - an IRI longer than its maximum: `400`, with the maximum in the message;
  - the pool after a renewed client certificate: the new pool replaces the current one once it has connected (`DatabaseService.replacePool`);
  - the request flow: the pre-parsing hook answers `401`, the guard `403` and the `400` of `x-on-behalf-of`.
- Own review on the pull request: two reviewers, for the content (was anything lost, and is it true to the code) and for the structure (the owner's decision, the acceptance criteria, the checks, the references and the rules for texts), and a check of each finding against the branch. One P2 and seven P3s, all fixed:
  - the check of named paths ran on the README but not on api-layer.md, where much of the README's text went; it now runs on api-layer.md and `core-api-boundaries.md` too, and AGENTS.md's rule row says so;
  - a row of the README's "Configuration" linked the time limits and the report limit to a section that does not name them;
  - "Clients" in the README read as if every client has secrets and a certificate;
  - the glossary's audit line left out the lines of reads under `AUDIT_LOG_READS=true`;
  - the glossary called the legacy input form "not deprecated", a position that no decision records; it now says what the standing decision says;
  - `OneDbSubjectGraphRepository` was named in no document;
  - the header of `docker-compose.yml`, a second list of the services, lacked `ca-fingerprint` and was not checked; it is now, and ADR 0001's list of the scopes is named above as a record that stays;
  - this note did not list where the two documents disagreed; it does above.
- Seen in the review, on `main`: the README's table of the TLS settings did not say that `TLS_CERT_FILE` and `TLS_KEY_FILE` are required with `TLS_MODE=required`; fixed here, at no cost.

## Remarks

- The README's "Configuration" gives the default of a setting only where no other section describes the setting; the limits are described where a client meets them, in api-layer.md.
- The glossary is in api-layer.md, at its end, so that both documents link one place.
- The OpenAPI document changes in two descriptions only, the description of the document and that of `POST /triples`; no schema, status or field changes.
- Copies outside the scope of this change remain: AGENTS.md names the storage tables and the forbidden endpoint families (#146), the plan names the routes and scopes (#147), and the header of the schema file names the tables (#71). Decision 3 of ADR 0001 lists the scopes as the decision made them; a decision record stays as it was, and its amendments say what changed.
- No document says where the OneDB schema comes from; the glossary says what it is, and that HD takes it as given.
