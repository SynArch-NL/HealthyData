# ADR 0010: HD ships a reference production image, and its Docker stack runs it

- Status: accepted (2026-11-24; completed 2026-12-18; built 2026-12-19; decision 3 amended 2026-12-19)
- Date: 2026-12-19
- Related: [README, "Running HD outside the development stack"](../../README.md#running-hd-outside-the-development-stack), `Dockerfile`, `docker-compose.yml`, [authentication plan, "Coordination with consumers"](authentication-implementation-plan.md#coordination-with-consumers), [#150](https://github.com/SynArch-NL/HealthyData/issues/150), [#111](https://github.com/SynArch-NL/HealthyData/issues/111)

## Context

No document said how HD is built and started outside its development stack, and the artifact a deployment runs was the one no check started.

- The `Dockerfile` copied nothing and ran `npm run dev`. The Docker stack mounted the working copy into it, under `NODE_ENV=development`, and ran `npm ci && npm run seed && npm run dev` on every start: the development runner, the development dependencies, and example data written straight into the tables, past SHACL validation.
- CI compiled the build and checked its decorator metadata, but never started it: the tests run through SWC, and the TLS smoke test ran the development runner.
- The authentication plan said that consumers build HD with a Dockerfile of their own, and that "production" means `NODE_ENV=production`. Each consumer derived the production image by itself, and HD's container ran as root wherever it ran.

## Decision

1. **The repository's `Dockerfile` is HD's reference image.** A build stage runs `npm ci`, `npm run build` and `npm run check:build`; the image holds the production dependencies and `dist/src`, sets `NODE_ENV=production` and starts `node dist/src/main.js` as the container's first process. It runs as the unprivileged user `node` (uid:gid `1000:1000`) over files that belong to root. Consumers build it themselves from their checkout of HD; publishing an image to a registry is not part of this decision.
2. **HD's Docker stack runs that image**, so the TLS smoke test in CI starts the build under `NODE_ENV=production`, answers `/health` through it, and checks that the process is the image's: `node dist/src/main.js` as the first process, uid `1000`, no sources and no development dependencies. The development tools of the stack, the seed and the database half of the smoke test, run in a container of their own from the build stage, with HD's settings, under `NODE_ENV=development`.
3. **`npm run seed` refuses `NODE_ENV=production`.** The generic fixtures are example data for development and tests.
   - *Amended 2026-12-19 ([ADR 0011](adr-0011-fail-closed-without-node-env.md)):* it needs `NODE_ENV=development` or `test`, so it also refuses an unset or empty `NODE_ENV`.
4. **The key files of HD's certificates belong to the image's user.** The certificate sidecars hand them over with `CERT_OWNER=1000:1000`; a key of root's with mode `0600` cannot be read by HD.

## Consequences

- The stack's HD refuses the development switches as a deployment does, the public secret of the development client `hd-dev` included: there `hd-dev` authenticates by its client certificate. A bearer credential needs a client with a secret of one's own in `HD_AUTH_CLIENTS`; CI generates one per run, and `npm run smoke:tls` takes it from `HD_SMOKE_CREDENTIAL`, which has no default any more.
- The stack no longer follows the working copy: a change reaches it through `docker compose up --build`. `npm run dev` stays the development runner outside the stack, and with it the TypeScript 6 alias of `@swc-node/register` ([#111](https://github.com/SynArch-NL/HealthyData/issues/111)). The stack no longer runs it, so `npm run smoke:tls` no longer shows that it emits the decorator metadata the `ValidationPipe` needs: `tests/dto-validation-metadata.spec.ts` runs `scripts/check-build-metadata.ts` under its register hook instead.
- A consumer whose stacks seed under `production` drops the seed, or seeds under `development`, before this change merges (decision of 2026-12-18). One that also runs HD's former `Dockerfile` with the working copy mounted and builds it at every start breaks with this change whatever happens to the seed, because the image runs as `node`, which cannot write there: it moves to the image right after this change, or runs that container as root explicitly (`user: root`) until it does (coordination rule 7 of the authentication plan). On 2026-12-19 the owner chose the first for such a consumer: its pull request, which also drops the seed, merges right after this change.
- Starting HD again after a crash is the supervisor's: a container restart policy or systemd.

## Options considered

- **The repository stays development-only**, and its documents give the start command of a deployment, with a CI step that starts the build once. Not chosen: the stack would keep testing another runner, other dependencies and another `NODE_ENV` than a deployment runs, and each consumer would keep deriving the image by itself.
- **The image runs as root.** Not chosen: HD needs no privilege, and as root a flaw in HD or a dependency could change HD's own code and whatever is mounted.
- **The seed in the image, guarded by a variable.** Not chosen: example data has no place in a deployment, and the seed writes past validation.
