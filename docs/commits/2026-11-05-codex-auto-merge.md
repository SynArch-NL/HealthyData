# Codex review and auto-merge in AGENTS.md

## Summary

The agent's pull request flow now ends in auto-merge: after its own review on the draft and Codex's review after `gh pr ready`, the agent enables auto-merge with a merge commit, and GitHub merges once the code owner has approved and every required check is green. The Codex review rules are now specific to this repository.

## Changes included

- `AGENTS.md`: `### Codex review` becomes `### Codex review and auto-merge`, in the owner's wording: draft, own review, ready, Codex's findings handled, a new Codex review after fixes, then `gh pr merge --auto --merge` on the agent's own pull requests with base `main`; the agent never approves a pull request and never enables auto-merge on one the user opened.
- `AGENTS.md`, `## Code Review Rules`: secrets and personal data (P0), a route without `@Public()` or `@RequireScopes(...)` (P0), and new persistent structures outside the term-kind tables, per-row placeholders in bulk SQL or `Promise.all` over queries on a transaction executor (P1).

## Verification

- Documentation only; no code or tests are affected.
- One light agent review (rules against the codebase, consistency with AGENTS.md, the auto-merge flow against the repository settings and the `main-via-pr` ruleset), each finding checked for refutation first. Held: every route carries `@Public()` or `@RequireScopes(...)`; the `Promise.all` and placeholder rules match the storage section; merge commits and auto-merge are allowed; the ruleset dismisses an approval on a later push, so auto-merge then waits for a new approval, and it has no bypass actors.
- Applied: the storage rule names the tables ADR 0002 allows (typed value tables and their lookup tables), not only term-kind tables, so Codex does not flag a permitted new datatype table; after a new Codex review the agent handles its result before enabling auto-merge, because Codex is not a required check.

## Remarks

- The section text is the owner's wording, with the two changes under Verification. It drops three details of the previous version (reading Codex's summary from `pulls/<n>/reviews`, the GraphQL call that resolves a thread, approval given after the last push) and the P1 rule for undocumented contract changes.
- Kept as worded by the owner: the read commands without `--paginate` (a long pull request may need it).
