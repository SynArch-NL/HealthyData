# Shared agreements in AGENTS.md

## Summary

`AGENTS.md` gets the block of shared agreements that all repositories of this organisation carry. It replaces the section on reviews on the pull request.

## Changes included

- `AGENTS.md`: the block "Shared agreements" before "Code Review Rules", with the pointer to the development environment's own instructions.
- `AGENTS.md`: "Reviews on the pull request" is removed; the block covers it. "Review before a pull request is ready" stays: it sets how deep the review goes in this project.

## Verification

- Documentation only; no code or tests are affected.
- The block equals its source byte for byte.
- Own review on the pull request: no findings on this repository. The external review runs on the pull request.

## Remarks

- The block is maintained centrally, not in this repository.
- The external review found that the rule on the environment contradicted existing text in this repository. The rule now covers new text; the existing text moves later.
