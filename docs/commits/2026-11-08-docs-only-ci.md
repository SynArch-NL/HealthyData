# Documentation skips the tests and the TLS smoke test

## Summary

A pull request that only changes documentation no longer runs the tests and the TLS smoke test.

## Changes included

- `.github/workflows/ci.yml`: a job `changes` classifies the changed files (`docs/**` and Markdown are documentation). `test` runs for code, and also when `changes` failed, so a failed classification never skips a required check. `tls-smoke` runs only after a `test` that passed.
- `README.md`, "Continuous integration": the rule.

## Verification

- The job graph is parsed and checked by hand: documentation only skips both required checks, which GitHub counts as passed; any other change, a push to `main` and a failed classification run both.
- The workflow itself runs on this pull request.

## Remarks

- No own code or tests are affected.
- The own review found that renamed files, Markdown outside the root and a base other than `main` could skip the checks wrongly; the job now lists renames under both names, counts only Markdown in the root, and runs in full for another base.
