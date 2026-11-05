# Codex review in AGENTS.md

## Summary

AGENTS.md now describes Codex as a second, independent reviewer after the agent's own review: a pull request opens as a draft, the agent reviews it, and marking it ready starts Codex's review. A new section `## Code Review Rules` gives Codex the repository's P0/P1 rules.

## Changes included

- `AGENTS.md`: subsection `### Codex review` under "Review before a pull request is ready" (draft-then-ready flow, where to read Codex's results, how to reply to and resolve its threads, how to ask for a new review, when a pull request counts as ready) and section `## Code Review Rules`.

## Verification

- Documentation only; no code or tests are affected.
- One light agent review (consistency, commands, process), with each finding checked for refutation first. Applied: read Codex's summary from `pulls/<n>/reviews` as well and paginate all three calls; name the commands to reply to a thread and to resolve it (GraphQL only); the code owner's approval must be given after the last push.

## Remarks

- Kept as given by the owner: the heading `## Code Review Rules` (Codex's documentation suggests `## Review guidelines`, but Codex reads the whole file) and the two generic rules; a rule for the storage constraint (ADR 0002) was suggested to the owner.
