# HD ships a reference production image, and its Docker stack runs it (#150)

## Summary

The repository's `Dockerfile` is now HD's reference image: the build, started with `node dist/src/main.js` under `NODE_ENV=production`, as the unprivileged user `node`, without development dependencies, sources or fixtures. HD's Docker stack runs that image, so CI's TLS smoke test starts what a deployment runs and checks that it is the image's process. `npm run seed` refuses `NODE_ENV=production`. The decision is ADR 0010 (option A of #150, decided by the owner on 2026-11-24, with its details on 2026-12-18).

## Changes included

The image:

- `Dockerfile`: a build stage (`npm ci`, `npm run build`, `npm run check:build`), a stage with the production dependencies only (`npm prune --omit=dev`), and the image itself with `package.json`, the lock file, those dependencies and `dist/src`, all owned by root; `NODE_ENV=production`, `USER node` (uid:gid `1000:1000`), `CMD ["node", "dist/src/main.js"]`, so that Node is the container's first process and Docker's stop signal reaches HD's shutdown hooks.
- `.dockerignore` lets only what the build needs reach the builder (`package.json`, the lock file, the two `tsconfig` files, `src/`, `scripts/`, `sql/`): not `.env`, `.pki/`, `.git`, `node_modules` or `dist`.

The stack (`docker-compose.yml`):

- `api` runs the image as built: no mount of the working copy, no `node_modules` volume, no command of its own, no `NODE_ENV` of its own. Its default client `hd-dev` authenticates by its client certificate only, because production refuses the public development secret; `HD_AUTH_CLIENTS` gives it a secret of one's own.
- `tools`, new, in HD's host group: the image's build stage, with HD's settings (a YAML anchor on `api`'s environment) and database certificate, under `NODE_ENV=development`, as the user `node`. On every `up` it runs `npm run seed` and exits, and HD starts after it; `docker compose run --rm --no-deps tools <command>` runs another of HD's scripts, as the TLS smoke test does for `scripts/smoke-db-tls.ts`.
- `api-cert` and `api-db-cert` hand their files to the image's user (`CERT_OWNER: "1000:1000"`).

The seed and the smoke tests:

- `scripts/seed.ts` refuses `NODE_ENV=production` before it connects, with the reason: the fixtures are example data, written past SHACL validation. `tests/seed-script.spec.ts` runs it with a configuration production accepts and files that do not exist, and expects the refusal before the seed reads them.
- `scripts/smoke-tls.ts` needs `HD_SMOKE_CREDENTIAL`: its default was the public development secret, which the stack's HD now refuses. `scripts/smoke-db-tls.ts` runs in `tools`, as HD's image holds no scripts. `scripts/smoke-renewal.ts` expects HD's certificate and key files to belong to uid `1000`.
- CI (`tls-smoke`): a step gives `hd-dev` a secret of the job (masked), its hash in `HD_AUTH_CLIENTS` and the credential in `HD_SMOKE_CREDENTIAL`; a step after the start checks HD's process in the container (`/proc/1`: `node dist/src/main.js`, uid `1000`, `NODE_ENV=production`), that every file under `/app` belongs to root, and that the image has no sources and none of `tsx`, `vitest`, `@typescript/native` and `@biomejs/biome`; the database check runs through `tools`.
- `tests/development-env.spec.ts` checks the anchor, that neither `api` nor `tools` mounts the working copy (in the short form, quoted or not, or the long form) or gets the passwords of `.env`, and the allowlist of `.dockerignore`.
- `npm run dev` emits the decorator metadata the `ValidationPipe` needs: `npm run smoke:tls` showed that while the stack ran HD that way. Now `tests/dto-validation-metadata.spec.ts` runs `scripts/check-build-metadata.ts` from the sources under `@swc-node/register`, the runner of `npm run dev`; `docs/api/api-layer.md`, AGENTS.md, ADR 0010 and the header of `scripts/smoke-tls.ts` say so.

Documents:

- ADR 0010 and its row in the decision index.
- README: a section "Running HD outside the development stack" (build, start, `NODE_ENV`, user and key files, Node version, schema, seed, restart after a crash, health); the Docker workflow, the quick flow and the smoke test command with the client certificate instead of the public secret; the `tools` service; CI.
- `docs/operations/pki.md`: the stack runs the reference image, `tools` in HD's host group, `CERT_OWNER` for HD's image. The authentication plan: the stack now tests the production configuration for HD, and rule 7 names the reference image.
- AGENTS.md: a rule for the image and the seed, with what checks it; `.env.example`: `HD_AUTH_CLIENTS`.

## Verification

- The full check on the final code: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` (1,649 tests in 100 files) and `npm run check:mutations` (14 of 14 mutations rejected).
- The `tls-smoke` job of CI, run locally as a script on a disposable copy of the stack (its own project name, published port and `net-db` subnet): the stack starts with `--wait`, the image check passes (`{"command":"node dist/src/main.js","uid":1000,"production":true,"sources":false,"tsx":false}`), `tools` seeds the two fixture files, `npm run smoke:tls` passes with client certificates optional (forced renewals, the database checks through `tools`, the write check) and required, and `npm run smoke:renewal` passes with HD's key files owned by uid `1000`: 98 checks. `docker compose stop api` then ends HD within a second, with exit status 0: the stop signal reaches it.
- `tests/seed-script.spec.ts` fails when the refusal is removed: the seed then fails on the database's CA file (`ENOENT`). The new test in `tests/dto-validation-metadata.spec.ts` fails when the script runs under tsx, which emits no metadata, instead of `@swc-node/register`.
- Review before ready: three reviewers (correctness and edge cases; security; tests and documentation) and a fourth who tried to refute every finding. One P2 survived: nothing showed any more that `npm run dev` emits the decorator metadata (fixed, above). The P3s and nits that survived are fixed: the seed test's dead assertion and its environment on Windows; the README on `NODE_ENV` (a deployment must not override it), on running the image under a dedicated uid, on `--build` after a change, and on keeping `certificateSubject` in `HD_AUTH_CLIENTS` (also `.env.example`); `CERT_OWNER` in pki.md's generic `api-cert` example; the plan's database check command and the host groups at the top of `docker-compose.yml`; the order of the consumers in ADR 0010 (below); the wording here; and the checks of the image and of the build context named above. Refuted: that `tools` should not mount `api_certs` (no regression: before, `api` mounted it as root with the development dependencies and network access; `tools` is in HD's host group, read-only, on the internal `net-db` only), and hardening beyond #150 (`no-new-privileges`, `cap_drop`, a read-only root, a digest pin).

## Remarks

- Consumers: the owner decided (2026-12-18) that a consumer whose stacks seed under `production` drops the seed in a pull request of its own before this one merges. A stack that also runs HD's former `Dockerfile` with the working copy mounted and builds it at every start stops working with this change whatever happens to the seed, because the image runs as `node`. Such a consumer either moves to the image in a pull request that merges right after this one, or first, before this one merges, drops the seed and runs that container as root explicitly (`user: root`), and moves to the image afterwards. The owner chose the first on 2026-12-19: the consumer's pull request, which drops the seed with the move, merges right after this one. A consumer that builds HD with a Dockerfile of its own keeps working, and moves when it is ready.
- The stack no longer follows a change to the working copy until `docker compose up --build`; `npm run dev` stays the development runner outside it, with the TypeScript 6 alias (#111).

## Merge of `main` after #236

`main` was merged into this branch after #236 (#123, ADR 0009) was merged. One conflict: both branches add a row after ADR 0008 in the index of `docs/architecture/README.md`. Both rows stay, ADR 0009 before ADR 0010. Git merged `README.md` and `docs/api/api-layer.md`, which both branches change, without a conflict: they change other sections. No code of either side conflicts. After the merge, the full check ran again: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` (1,647 tests in 101 files) and `npm run check:mutations` (14 of 14 mutations rejected). A review of the merge compared each side's change file by file with what the merge brought, and found nothing lost or doubled; the seed's fixtures and the write check of `npm run smoke:tls` keep to ADR 0009 (subjects and predicates are absolute IRIs).
