# CI: the self-hosted runner under its own account

## Summary

The self-hosted runners of HD and the consuming repositories move from the server's user to a dedicated account without `sudo`, outside the `docker` group, with its own rootless Docker. As the server's user, a job could use that user's GitHub login and, through the `docker` group, become root on the host. The account change itself is server configuration, done outside the repository; this commit adjusts what the repository says and binds the e2e database of CI to the loopback interface.

## Changes included

- `.github/workflows/ci.yml`: the `postgres` service publishes its port as `127.0.0.1::5432`, a free host port on the loopback interface only, instead of on every interface; its password is a fixed test value. `job.services.postgres.ports['5432']` still names the host port.
- `README.md`, "Continuous integration": the runner's account (no `sudo`, no `docker` group, rootless Docker, no personal credentials) and the shared lock file `/var/lib/ci-locks/smoke.lock` of the repositories on the server; the service's loopback port.

## Verification

- The workflow of this pull request runs the e2e suites against the service on its loopback port (the job fails when `DB_PORT` does not reach it).

## Remarks

- HD's own jobs do not take the shared lock; the consuming repositories' smoke jobs do, and they move from `$HOME/.ci-locks/smoke.lock` to `/var/lib/ci-locks/smoke.lock`, which every account on the server can open, in their own pull requests.
- The workflow works with the runner as the server's user and as the dedicated account.
