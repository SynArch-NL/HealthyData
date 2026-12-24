# Contributing

## Work and decisions

Work is tracked in GitHub issues, and every pull request has one; the rules are in `AGENTS.md`, "Work and decisions". Decisions are indexed in [docs/architecture/README.md](docs/architecture/README.md).

An application that uses HD and needs something from it files a request: an issue from the template "Request from a consumer". `AGENTS.md`, "Requests from consumers", says what happens with it.

## Commit notes

Every pull request with code comes with a short Markdown summary of its change in the repository: one note, also when it has several commits.

Use the `docs/commits/` folder for this.

## Workflow

1. Create a new Markdown file under `docs/commits/` for the pull request.
2. Use a file name that makes the date and topic recognizable, for example `2026-04-14-workstation-test-enablement.md`.
3. Describe at least:
   - the summary of the change
   - the files or areas of change included
   - the verification or tests performed
   - relevant remarks or local points of attention, with a link to its issue for anything that is still work
4. Include this Markdown file in the first commit with code, and update it when a later commit changes what it says.

Write documentation and commit notes in English.

## Code style

Biome formats the TypeScript and JavaScript, as `biome.json` sets it. Run `npm run format` before a commit; CI fails on a file that is not in that form (`npm run check:format`). An editor that formats on save runs Biome once, and some call chains get their final form only in a second pass, so run `npm run format` all the same. A comment in `src/` ends within 100 characters as well, which the formatter leaves to you and `tests/source-rules.spec.ts` checks.

Biome also lints them, with the rules of `biome.json`: no unused imports, variables, private class members or function parameters. CI fails on a finding (`npm run check:lint`), which `npm run format` does not fix. A parameter that stays only for its position, such as the first of `(_, index)`, starts with `_`.

## Local configuration

- Local `.env` files do not belong in Git.
- Use `.env.example` as the starting point for local configuration.
- Keep temporary local files outside the working copy; `.gitignore` lists only what the project's own commands create, and local `.env` files.
