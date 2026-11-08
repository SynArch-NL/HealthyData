# The runner comes from a variable

## Summary

The workflow's runner now comes from the Actions variable `CI_RUNS_ON`. Without it the jobs stay on the repository's own runner. Text about one particular machine moves out of the repository.

## Changes included

- `.github/workflows/ci.yml`: `runs-on` reads `CI_RUNS_ON`; a pull request from a fork always goes to a GitHub-hosted runner.
- `README.md`, `AGENTS.md`, `docs/architecture/authentication-implementation-plan.md`: no reference to one machine.

## Verification

- This pull request's own run shows that the jobs land on the repository's runner.

## Remarks

- No code or tests are affected.
