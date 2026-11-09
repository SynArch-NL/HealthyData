# Contributing

## Work and decisions

Work is tracked in GitHub issues, and every pull request has one; the rules are in `AGENTS.md`, "Work and decisions". Decisions are indexed in [docs/architecture/README.md](docs/architecture/README.md).

## Commit notes

Every code change included in a commit comes with a short Markdown summary of that commit in the repository.

Use the `docs/commits/` folder for this.

## Workflow

1. Create a new Markdown file under `docs/commits/` for the commit.
2. Use a file name that makes the date and topic recognizable, for example `2026-04-14-workstation-test-enablement.md`.
3. Describe at least:
   - the summary of the change
   - the files or areas of change included
   - the verification or tests performed
   - relevant remarks or local points of attention, with a link to its issue for anything that is still work
4. Include this Markdown file in the same commit as the code changes it relates to.

Write documentation and commit notes in English.

## Local configuration

- Local `.env` files do not belong in Git.
- Use `.env.example` as the starting point for local configuration.
- Temporary local log or test artifacts should be ignored through `.gitignore`.
