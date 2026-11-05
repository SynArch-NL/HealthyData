# Reviews on the pull request

## Summary

Both reviews now live on the pull request itself. The agent posts its own review as a COMMENT review with one inline comment per finding, answers and resolves every thread, its own and Codex's, and enables auto-merge only after Codex has reviewed the head commit and every Codex finding is handled.

## Changes included

- `AGENTS.md`: `### Codex review and auto-merge` becomes `### Reviews on the pull request`. New: the own review as a COMMENT review with inline comments (file, line, failure scenario); a reply with the commit and what changed (or why it stays) and a resolved thread for every finding; waiting for Codex's review of the head commit before auto-merge. Removed: how to read Codex's comments through the API and asking the user for `@codex review`; if Codex does not review, the agent asks the user. The auto-merge rules are unchanged.

## Verification

- Documentation only; no code or tests are affected.
- One light agent review, findings checked for refutation and posted on the pull request; see Remarks.

## Remarks

- The review's outcome is recorded on the pull request.
