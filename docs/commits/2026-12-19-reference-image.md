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

- `scripts/seed.ts` refuses `NODE_ENV=production` before it connects, with the reason: the fixtures are example data, written past SHACL validation. `tests/seed-script.spec.ts` runs it with a configuration production accepts and no database, and expects the refusal at once.
- `scripts/smoke-tls.ts` needs `HD_SMOKE_CREDENTIAL`: its default was the public development secret, which the stack's HD now refuses. `scripts/smoke-db-tls.ts` runs in `tools`, as HD's image holds no scripts. `scripts/smoke-renewal.ts` expects HD's certificate and key files to belong to uid `1000`.
- CI (`tls-smoke`): a step gives `hd-dev` a secret of the job (`HD_AUTH_CLIENTS`, masked, and `HD_SMOKE_CREDENTIAL`); a step after the start checks HD's process in the container (`/proc/1`: `node dist/src/main.js`, uid `1000`, `NODE_ENV=production`) and that the image has no sources and no `tsx`; the database check runs through `tools`.
- `tests/development-env.spec.ts` checks the anchor, and that neither `api` nor `tools` mounts the working copy or gets the passwords of `.env`.

Documents:

- ADR 0010 and its row in the decision index.
- README: a section "Running HD outside the development stack" (build, start, `NODE_ENV`, user and key files, Node version, schema, seed, restart after a crash, health); the Docker workflow, the quick flow and the smoke test command with the client certificate instead of the public secret; the `tools` service; CI.
- `docs/operations/pki.md`: the stack runs the reference image, `tools` in HD's host group, `CERT_OWNER` for HD's image. The authentication plan: the stack now tests the production configuration for HD, and rule 7 names the reference image.
- AGENTS.md: a rule for the image and the seed, with what checks it; `.env.example`: `HD_AUTH_CLIENTS`.

## Verification

- The full check on the final code: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` (1,647 tests in 100 files) and `npm run check:mutations` (14 of 14 mutations rejected).
- The `tls-smoke` job of CI, run locally as a script on a disposable copy of the stack (its own project name, published port and `net-db` subnet): the stack starts with `--wait`, the image check passes (`{"command":"node dist/src/main.js","uid":1000,"production":true,"sources":false,"tsx":false}`), `tools` seeds the two fixture files, `npm run smoke:tls` passes with client certificates optional (forced renewals, the database checks through `tools`, the write check) and required, and `npm run smoke:renewal` passes with HD's key files owned by uid `1000`: 98 checks. `docker compose stop api` then ends HD within a second, with exit status 0: the stop signal reaches it.
- `tests/seed-script.spec.ts` fails when the refusal is removed: the seed then waits for a database.

## Remarks

- Consumers: a stack that runs HD's former `Dockerfile` with the working copy mounted, and builds and seeds under `production` at every start, stops working with this change. Its move to the image is a change in that consumer, which merges right after this one.
- The stack no longer follows a change to the working copy until `docker compose up --build`; `npm run dev` stays the development runner outside it, with the TypeScript 6 alias (#111).
