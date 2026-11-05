# Codex review and auto-merge in AGENTS.md

## Summary

The agent's pull request flow now ends in auto-merge: after its own review on the draft and Codex's review after `gh pr ready`, the agent enables auto-merge with a merge commit, and GitHub merges once the code owner has approved and every required check is green. The Codex review rules are now specific to this repository.

## Changes included

- `AGENTS.md`: `### Codex review` becomes `### Codex review and auto-merge`, in the owner's wording: draft, own review, ready, Codex's findings handled, a new Codex review after fixes, then `gh pr merge --auto --merge` on the agent's own pull requests with base `main`; the agent never approves a pull request and never enables auto-merge on one the user opened.
- `AGENTS.md`, `## Code Review Rules`: secrets and personal data (P0), a route without `@Public()` or `@RequireScopes(...)` (P0), and new persistent structures outside the term-kind tables, per-row placeholders in bulk SQL or `Promise.all` over queries on a transaction executor (P1).

## Verification

- Documentation only; no code or tests are affected.
- One light agent review; see Remarks for its outcome.

## Remarks

- The section text is the owner's wording. It drops three details of the previous version (reading Codex's summary from `pulls/<n>/reviews`, the GraphQL call that resolves a thread, approval given after the last push) and the P1 rule for undocumented contract changes.
