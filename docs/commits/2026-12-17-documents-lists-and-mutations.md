# Documents, lists and dependencies are checked, and a mutation sample

## Summary

Issue [#154](https://github.com/SynArch-NL/HealthyData/issues/154), last part. The documents are compared with the repository, two lists have one source, CI looks for advisories, and a script breaks the core on purpose to see whether the tests notice. `src/` is unchanged.

## Changes included

- **`scripts/check-documents.mts`** (`npm run check:documents`), also run by `tests/documents.spec.ts`:
  - relative links and their anchors resolve, in every document but the notes in `docs/commits/`, which describe the repository of their day;
  - the paths and file names that AGENTS.md, the README and `CONTRIBUTING.md` name exist, also a path from a deeper folder (`lexical/uri.ts`) and one in a command or a code block;
  - the npm scripts that a document, the workflow, the Dockerfile, `docker-compose.yml` or a script in `docker/` names exist;
  - the README and `core-api-boundaries.md` list every table of the schema file, the README and `pki.md` every service of `docker-compose.yml`, and `.env.example` and the README every setting of `env.schema.ts`;
  - the lists of tables, the list of services in the README and `.env.example` name nothing that is gone.
- **CI** checks the documents also for a pull request that changes only documentation. That skips the tests, so the job that classifies the changes runs the script, with Node alone. A problem fails that job, after which the tests run and fail too.
- **What the documents lacked**: the README the service `ca-fingerprint` and the settings `HOST`, `PORT` and `DB_IDLE_TIMEOUT_MS`, and the host groups in `pki.md` the migration step (`schema` and `schema-cert`).
- **Lists with one source:** the tests empty the tables of the schema file (`tests/onedb-test-db.ts` had a list of its own), and the `dataType` values of the OpenAPI document are compared with that file.
- **Dependencies:** `npm audit --omit=dev --audit-level=high` runs in CI, after the tests. `package.json` names the Node version in `engines`, and a test compares it with the Dockerfile and the workflow.
- **`scripts/check-mutations.mts`** (`npm run check:mutations`): fourteen changes of one statement, to the lock of each write path and of an audit, the state hash, the fallback of incremental validation and the check of `shapes:write`. Each is applied alone to a copy of the working tree, and the test files named for it must fail. It runs on demand. `npm test` checks only that its list fits the code.
- **AGENTS.md**: the checks in "Rules" and the two commands.

The random cases of `tests/validation/incremental-equivalence.spec.ts` already have literals that are spelled like a node or a class, so "Terms" of the issue needed no change.

## Verification

- `npm run check:mutations`: all fourteen rejected. It takes about a minute and a half.
- The samples in `tests/documents.spec.ts` show that each kind of problem is found: a link, a reference, an anchor, a path, a file name, a script in a document and in the workflow, a new table, service and setting, and one that is gone, and a list whose heading or source is gone. Others show what is no problem.
- `node scripts/check-documents.mts` ran in a copy without `node_modules`, as in CI: it passes, and fails with a broken link in the README.
- `npm run check:mutations` removes its copy after Ctrl-C too, says so when PostgreSQL is unreachable, and works with another repository inside the checkout.
- `npm audit` finds one moderate and one low advisory in the production dependencies, below the level that fails.
- `npm run typecheck`, `npm run build`, `npm run check:build` and `npm test` (98 files, 1,584 tests) against a disposable PostgreSQL.
- Own review of the first version: two P2, eight P3 and a nit, all fixed. A test did not work with the line endings of Windows; a path that does not start at the root was not checked; and a list counted as complete when its section named everything somewhere, which had hidden that `pki.md` lacked the migration step.
- Own review of those fixes: seven P3 and a nit, all fixed. A quoted path with a space was refused, a missing backtick hid the paths in the next rows of a table, and `tsx` could end the mutation script after Ctrl-C before it removed its copy, so Node runs it now.

## Remarks

- A new advisory of high severity fails CI for every pull request with code until the dependency is updated, also when the pull request does not touch it. One with only documentation skips that job.
- `engines` is `^22.18.0`: from that version Node runs a TypeScript file as it is, which the document check in CI relies on. npm warns about another version and does not refuse it.
- The check of the documents does not know every form of Markdown: an HTML link, a code block in a quotation and emphasis in a heading are not handled. None of them is in use.
- A setting that code reads past `env.schema.ts` is not found, nor is a path that a document writes without backticks.
