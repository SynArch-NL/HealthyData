# CI on the self-hosted runner

## Summary

GitHub stopped starting jobs on GitHub-hosted runners for the organisation (billing). The repository now has a self-hosted runner on the development server, and the CI workflow runs there.

## Changes included

- `.github/workflows/ci.yml`: `runs-on: [self-hosted, Linux, X64]`. The PostgreSQL service container publishes its port on a free host port of Docker's choice instead of 5432, and the test step gets `DB_PORT` from `job.services.postgres.ports['5432']`: the runner shares the host with other Docker stacks, so a fixed port could be taken.
- `README.md` ("Continuous integration"): where CI runs, and what the runner can and cannot do (Docker yes, `sudo` no).

## Verification

- The workflow of this pull request ran on the self-hosted runner (result in the pull request).

## Remarks

- The runner (`ubuntu-acer`) is a systemd service on the development server, as the server's user; `systemctl status 'actions.runner.SynArch-NL-HealthyData.*'` shows it. Jobs of this repository run one at a time.
- A job on this runner cannot install system packages; everything it needs (Docker, the PostgreSQL image) is on the server or comes through Docker and `actions/setup-node`.
