# Work and decisions

## Summary

The repository moves to the way of working in "Work and decisions" in `AGENTS.md`: GitHub issues are the only source for what has to be done, and `docs/architecture/README.md` is the one entry point for decisions. The repository had no to-do file, so none is removed.

## Changes included

- `AGENTS.md`: the line that says the repository has moved; a link to the index; a review finding that is still work later becomes an issue; "purely editorial" is replaced by "correction" as the section defines it.
- `docs/architecture/README.md`: new index with the two ADRs and a table of the existing decisions and decision sections. Old decisions are not rewritten as ADRs.
- `CONTRIBUTING.md`: where work and decisions are; a remark that is still work links to its issue.
- `README.md` and `docs/architecture/core-api-boundaries.md`: they said no storage tables may be added, and the list in the second named none of the tables of ADR 0002; both now follow ADR 0002. Both refer to the index.
- `docs/architecture/authentication-implementation-plan.md`: refers to the index, and links the open decision on phase 3 to its issue.

## Verification

- Documentation only; no code or tests are affected.

## Remarks

- Historical documents and commit notes are unchanged.
