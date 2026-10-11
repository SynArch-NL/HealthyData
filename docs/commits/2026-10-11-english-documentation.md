# English documentation

## Summary

All documentation in the repository was written in Dutch. It is now in English, so it reads the same for everyone who works on the API, including coding agents. Shared agent instructions are added in `AGENTS.md`.

The translation keeps the content: no facts, numbers, file names or code identifiers change. Historical commit notes describe the code as it was at the time and are translated as they were, including references to tables that no longer exist.

## Changes included

- `README.md`, `CONTRIBUTING.md`, `docs/api/api-layer.md`, `docs/architecture/core-api-boundaries.md`: translated.
- `docs/architecture/incrementele-validatie.md` renamed to `docs/architecture/incremental-validation.md` and translated; the references in `README.md` and the commit notes follow.
- `docs/commits/*.md` and `docs/commit-summary-*.md`: translated. The note sections are now Summary, Changes included, Verification and Remarks.
- `CONTRIBUTING.md`: documentation and commit notes are written in English.
- OpenAPI descriptions (`@ApiOperation`, `@ApiProperty` and similar) in `src/api/triples/triples.contracts.ts`, `src/api/triples/triples.controller.ts`, `src/api/validation/validation.contracts.ts`, `src/api/validation/validation.controller.ts` and the document description in `src/app.setup.ts`: translated. Two descriptions had double-encoded characters (`Ã©Ã©n`, `meegeÃ«xpandeerd`); the English text replaces them. Only description strings change, no behavior.
- `postman/HealthyData OneDB Core API.postman_collection.json`: the collection description.
- `AGENTS.md` (new): instructions for coding agents (commands, the test database, the storage model, the validation design, conventions). `CLAUDE.md` (new) only imports it, so Claude Code and Codex read the same instructions.

## Verification

- `npm run typecheck` and `npm run build`.
- The unit tests (`npx vitest run --exclude "tests/**/*.e2e-spec.ts"`); no test asserts on the translated descriptions.
- A search for common Dutch words over all Markdown files, `src`, `scripts`, `tests`, `sql`, `docker` and `postman` finds nothing.

## Remarks

- Some translated OpenAPI descriptions still describe the older "pragmatic SHACL subset" behavior, as the Dutch text did. Bringing them in line with the SHACL Core validation is a separate change.
- Clients that generate code or snapshots from the OpenAPI contract see changed description texts; the schemas, routes and limits are unchanged.
