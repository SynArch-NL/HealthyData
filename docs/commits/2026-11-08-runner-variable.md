# The runner comes from a variable

## Summary

The workflow's runner now comes from the Actions variable `CI_RUNS_ON`. Without it the jobs stay on the repository's own runner. Text about one particular machine moves out of the repository.

## Changes included

- `.github/workflows/ci.yml`: `runs-on` reads `CI_RUNS_ON`; the variable holds one runner label; a pull request from a fork goes to a GitHub-hosted runner, unless it changes the workflow.
- `README.md`, `AGENTS.md`, `docs/architecture/authentication-implementation-plan.md`: no reference to one machine.

## Verification

- This pull request's own run: every job landed on the repository's runner and passed, including the TLS smoke test.
- Independent review, then a second agent that tried to refute each finding. Outcome: corrected the claim about forks, the format of the variable, the sentence about system packages, and this note.

## Remarks

- No code or tests are affected.
