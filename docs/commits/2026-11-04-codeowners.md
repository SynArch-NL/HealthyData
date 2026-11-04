# Code owner for the default branch

## Summary

`.github/CODEOWNERS` names the repository owner as the code owner of every file. Together with the repository ruleset `main-via-pr`, which requires one code-owner approval given after the last push, no change reaches `main` without the owner's review.

## Changes included

- `.github/CODEOWNERS`: `* @SynArch-NL`.

## Verification

- The rule was tested on a disposable repository on 2026-11-04: a pull request opened by an automated contributor cannot be merged without the owner's approval; after the approval it can; a push after the approval blocks the merge again; the owner merges without a bypass.
- No code changes; no tests are affected.

## Remarks

- Until automated contributors work under GitHub App identities of their own, their pull requests are opened under the owner's account, which cannot approve its own pull request; the owner then merges with the ruleset bypass.
- The ruleset is repository configuration, applied by the owner once this file is on `main`.
