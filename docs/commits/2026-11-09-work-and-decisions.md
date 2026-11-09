# Work and decisions

## Summary

The repository moves to the way of working in "Work and decisions" in `AGENTS.md`: GitHub issues are the only source for what has to be done, and `docs/architecture/README.md` is the one entry point for decisions. The repository had no to-do file, so none is removed.

## Changes included

- `AGENTS.md`: the line that says the repository has moved; a link to the index; a review finding that is still work later becomes an issue; "purely editorial" is replaced by "correction" as the section defines it.
- `docs/architecture/README.md`: new index with the two ADRs and a table of the existing decisions and decision sections. Old decisions are not rewritten as ADRs.
- `CONTRIBUTING.md`: where work and decisions are; a remark that is still work links to its issue.
- `README.md` and `docs/architecture/core-api-boundaries.md`: their statements about what may be added to the storage model, and their lists of tables, now follow ADR 0002. Both refer to the index, and `README.md` no longer reserves the namespace for annotation triples.
- `docs/architecture/authentication-implementation-plan.md`: refers to the index and to the open decision on phase 3 ([#70](https://github.com/SynArch-NL/HealthyData/issues/70)); the passages that described storage from before ADR 0002 now follow it.
- `docs/architecture/adr-0001-authentication-and-authorization.md`: the `shapes:write` rule follows the plan and the code; the earlier rule left a gap in the default configuration.
- `docs/operations/pki.md` and `docs/api/api-layer.md`: refer to the index where they state an indexed decision.

## Verification

- Documentation only; no code or tests are affected.
- The shared block in `AGENTS.md` is byte-for-byte unchanged, and every link and anchor in the index resolves against the files in the repository.
- Own review: two reviewers on separate angles (the index against the documents, and the working rules), then a separate agent that tried to refute every finding. The findings that survived are fixed in this pull request, apart from the one below.

## Remarks

- Historical documents and commit notes are unchanged.
- The comment at the top of `sql/OneDB Postgres.sql` still omits the lookup tables; that is [#71](https://github.com/SynArch-NL/HealthyData/issues/71).
