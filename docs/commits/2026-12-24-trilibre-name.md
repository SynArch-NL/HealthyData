# The project is called Trilibre

## Summary

Issue [#328](https://github.com/SynArch-NL/HealthyData/issues/328). "HealthyData" is easily confused with a research programme of a similar name, and "OneDB" is the name of a commercial database server. The project is called Trilibre (triple + libre): an open, generic triple store and API on PostgreSQL.

## Changes included

- `README.md`, `AGENTS.md`, `docs/api/api-layer.md` (its introduction and the glossary) and `docs/architecture/README.md` (the decision): the name, with the earlier one beside it.
- `src/app.setup.ts`: the title of the OpenAPI document is `Trilibre API`, and the first sentence of its description is that of the README.
- `package.json` and `package-lock.json`: the package is called `trilibre`, with a new description. The package is not published.
- `sql/OneDB Postgres.sql`: the comment on the first line.

## What stays

- HD, the short name in the documents, the code and the settings `HD_*`.
- OneDB, the name of the PostgreSQL schema: the files in `sql/`, the database, the roles `onedb_api` and `onedb_owner`, and the classes. Existing databases and certificates carry these names.
- `urn:healthydata:onedb:meta:`, the reserved namespace: it is part of the API contract.
- The names in the certificates of the development stack (`healthydata.hd-dev.test`, the provisioner `healthydata`): existing volumes carry them.
- The hint in `sql/OneDB Postgres.sql` that names an old commit, the earlier notes in `docs/commits/` and the text of earlier decisions.
- The links to the repository, until it has its new name. GitHub forwards them after that.

No route, status, scope, setting or stored value changes.

## Verification

- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 2,485 tests passed, 134 files.

## Remarks

- A client that compares the whole OpenAPI document sees the new title and description. The paths and schemas are the same.
