# Reviews on the pull request

## Summary

Both reviews now live on the pull request itself. The agent posts its own review as a COMMENT review with one inline comment per finding, answers and resolves every thread, its own and Codex's, and enables auto-merge only after Codex has reviewed the head commit and every Codex finding is handled.

## Changes included

- `AGENTS.md`: `### Codex review and auto-merge` becomes `### Reviews on the pull request`.
  - New: the own review as a COMMENT review with one inline comment per surviving finding (file, line, failure scenario; a finding outside the diff in the review body); a reply with the commit and what changed, or why it stays, and a resolved thread for every finding (a finding in the review body, which has no thread, gets the reply as a comment on the pull request); a behavior-changing fix gets the own review again; auto-merge only after Codex has reviewed the head commit.
  - Removed: reading Codex's comments through the API, and asking the user to comment `@codex review`. If Codex does not review, the agent now just asks the user, and it never comments `@codex review` itself.
  - Unchanged: auto-merge with a merge commit only on the agent's own pull requests with base `main`, never on one the user opened, and the agent never approves.

## Verification

- Documentation only; no code or tests are affected.
- One light agent review, each finding argued against for refutation, posted on the pull request as a COMMENT review. Six survived and were fixed: reply to every finding, not only fixed ones; the agent never comments `@codex review`; a behavior-changing fix gets the own review again; inline comments only for surviving findings, one outside the diff in the review body; this note names the outcome; the Changes list is unambiguous. Three were refuted (the removed sentence on what starts Codex's review, "angle" versus "lens", an editorial pull request without own review).

## Remarks

- Codex's review found one P2: a finding outside the diff sits in the review body, which has no thread to reply to and resolve. Fixed: such a finding gets its reply as a comment on the pull request.
