# Machine-wide lock file out of the README

## Summary

The README no longer names the lock file of the server's repositories: HD's own jobs do not take it, and the locks are moving to one per repository, which belongs to the server's configuration.

## Changes included

- `README.md`, "Continuous integration": the sentence about `/var/lib/ci-locks/smoke.lock` is removed.

## Verification

- Documentation only; no code or tests are affected.
- `git grep -n smoke.lock -- .github README.md` is empty.
- No own review: a purely editorial change. Codex reviews the pull request.

## Remarks

- Earlier commit notes keep their mention of the file; they record what was true then.
