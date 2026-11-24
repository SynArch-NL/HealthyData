# AGENTS.md states what the code does

## Summary

Issue [#146](https://github.com/SynArch-NL/HealthyData/issues/146). Twelve statements in the project part of `AGENTS.md` did not match the code or the stack at `b9b68fa`, and its hard rules were spread over long descriptive bullets without saying what enforces them. `AGENTS.md` is loaded into every agent session, so a wrong statement there steers every next session.

The project part now opens with a table "Rules": each rule names the test or check that enforces it, says "review only" where nothing does, and links the issue of a known gap. The descriptive sections keep the facts and refer to the table instead of restating the rules. The shared agreements block and "Code Review Rules" are unchanged.

## Changes included

- `AGENTS.md`, corrected statements:
  - `src/domain` is described as it is: without SQL or database access, but three files throw `BadRequestException`, two import types from `src/infrastructure`, and `inferRdfSemanticsFromStoredValue` switches on the `dt*` table names (#143). The README's layer list names the same exceptions.
  - `TripleRepository` holds the SQL apart from the `DELETE` that `mutateTriples` runs itself (#143).
  - DTOs are in `*.contracts.ts` except `TripleTransactionDto`, which sits in its controller file.
  - `npm run smoke:triple-batch-performance` names its precondition: it sends no credential over plain HTTP, so it works only against `npm run dev` with `TLS_MODE=off` and `AUTH_DISABLED=true` (#155).
  - The stack's API is at `https://localhost:3000`: its certificate names `localhost`, not `127.0.0.1`.
  - `npm run test:integration` runs the same tests as `npm test`, with `DB_USER=onedb` and `DB_PASSWORD=change-me` as defaults (#137).
  - The schema file is applied again by the stack's `schema` service and by the test bootstrap; the Docker init scripts run only on an empty volume.
  - A 503 of the validation layer carries `code`; `retryable` is `false` where set and missing for an engine failure the worker reports (#129).
  - The legacy validation classes: which of them the legacy routes use, and that `ValidationService` and the branches for a missing core validator cannot run in production (#139).
  - The route table of `tests/auth/route-scopes.spec.ts` covers the controllers' routes; `GET /docs-yaml` and requests that Fastify's router answers itself escape it (#127).
  - The test bootstrap truncates the OneDB tables except `dataTypes`, not all of them; most suites do so before each test, some also after.
  - The generic-API rule names `/dataset` as a data-collection family and says that the audit `POST /validation/dataset` is not one.
- `AGENTS.md`, additions: the table "Rules"; `src/common` and the place of the configuration token in "Layers"; that the audit line is written at log level `log` (#128); that the worker source has no compiler check (#141); no formatter either (#153).
- `README.md`: the `domain/` line of "Architecture", and the 503 of the SHACL section, which now says when `retryable` is missing (#129).
- `AGENTS.md`, own review: the lock rule names the best-effort batch's early `shapes:write` check, which reads without the lock on purpose, and the `shapes:write` bullet mentions it.

## Verification

- Every statement that changed was checked against the code at `b9b68fa`: the imports of `src/domain`, `triple.service.ts:103`, `triple-transaction.controller.ts:10`, `scripts/triple-batch-performance.ts`, the `CERT_SANS` of `api-cert` in `docker-compose.yml`, `scripts/run-integration-tests.ts` and `tests/onedb-test-db.ts`, `docker/postgres/initdb/20-onedb-roles.sh`, `core-validation.service.ts`, `validation.module.ts` and `validation.controller.ts`, `app.setup.ts`, `audit.interceptor.ts` and `log-levels.ts`.
- The test names in the table were looked up in the test files. `GET /docs-yaml` (401 without and 200 with a credential holding only `validation:read`) and `GET /triples/%zz` (Fastify's own 400, without `WWW-Authenticate`, also with a credential) were run against the application.
- The shared agreements block and "Code Review Rules" are byte for byte as on `main`.
- `npm run typecheck` passes; the change touches no code.
- Own review (correctness, then a second reviewer who tried to refute each finding): four findings, all of which stood and are fixed. The lock rule was too absolute for the best-effort batch's early scope check; the suites also truncate after their tests, which the first version of this note denied; `src/domain` also holds storage names; and the README's 503 sentence contradicted the corrected AGENTS.md.

## Remarks

- The rules that the table marks "review only" or links to an open issue get their checks through #154 and the linked issues; this change only states where each stands.
- `CONTRIBUTING.md` still says a commit gets a new note file, where practice is one note per pull request; that is #155.
