# HD runs as production unless NODE_ENV says otherwise, and loads `.env` only in its development commands

## Summary

Issue [#131](https://github.com/SynArch-NL/HealthyData/issues/131), decided by the owner on 2026-11-24 (option A) and 2026-12-18, recorded as [ADR 0011](../architecture/adr-0011-fail-closed-without-node-env.md).

- An unset or empty `NODE_ENV` now counts as `production`.
- The development switches need an explicit `NODE_ENV=development` or `test`:
  - `TLS_MODE=off`;
  - `AUTH_DISABLED=true`;
  - `DB_SSL_MODE=disable` or `require`;
  - the public secret of the development client.
- `npm run seed` also needs `development` or `test`.
- `dotenv` is removed. `npm run dev` loads `.env` with Node's own `--env-file=.env` and needs one; `npm run seed` loads it with `--env-file-if-exists=.env` when it exists. Nothing else loads it.

## Changes included

- `src/validation/env.schema.ts`:
  - `NODE_ENV` defaults to `production`, and an empty value counts as unset.
  - The four refusals end in one text: "needs NODE_ENV=development or test (without NODE_ENV HD runs as production)". The old text, "is not allowed when NODE_ENV=production", did not fit a `NODE_ENV` that is unset.
- `src/main.ts` and `scripts/seed.ts` no longer import `dotenv/config`.
- `scripts/seed.ts`: its refusal names the same condition.
- `package.json` and `package-lock.json`:
  - `dotenv` is removed;
  - `dev` is `node --env-file=.env --watch -r @swc-node/register src/main.ts`. The owner's decision named `--env-file-if-exists` for both commands, but Node 22's watch mode crashes on a missing env file (`ENOENT` from `fs.watch`), so `dev` needs its `.env` and names it when it is missing;
  - `seed` is `node --env-file-if-exists=.env --import tsx scripts/seed.ts`;
  - `start` is unchanged and loads no file.
- `docker-compose.yml`: `DOTENV_PATH: /dev/null` leaves the environment of the `api` and `tools` services. HD loads no `.env`, so the setting has nothing left to stop. The comment says so.
- Tests:
  - `tests/auth/auth-config.spec.ts` and `tests/db/pg-ssl-options.spec.ts` check each refusal three ways: with `NODE_ENV=production`, without `NODE_ENV` and with an empty one. They also check that `development` and `test` allow the switches, and that an unknown value such as `staging` is refused.
  - `tests/seed-script.spec.ts` checks the seed's refusal the same three ways. It starts the seed as `npm run seed` does, but without `--env-file-if-exists`, so a developer's `.env` stays out.
  - `tests/development-env.spec.ts`:
    - `.env.example` sets `NODE_ENV=development`, read with Node's own parser (`util.parseEnv`) instead of `dotenv`;
    - only `dev` and `seed` load an env file, and `start` stays `node dist/src/main.js`;
    - nothing in `src/` or `scripts/` loads one (`loadEnvFile`, `dotenv`, `--env-file`);
    - the environment block of the stack's HD names neither `DOTENV_PATH` nor `NODE_ENV`, so the image's `production` stands.
  - Every test that calls `parseEnv` with an explicit object and a development switch now passes `NODE_ENV: 'test'` or `'development'`.
- Documents:
  - ADR 0011 and its row in `docs/architecture/README.md`;
  - `.env.example`, whose `NODE_ENV=development` is now explained;
  - the README: the settings of `TLS_MODE` and `DB_SSL_MODE`, the development server, the table of scripts, "Running HD outside the development stack" (a new item "Settings") and the Docker stack;
  - `docs/api/api-layer.md`;
  - the authentication plan's tables of settings and its coordination rule 7;
  - ADR 0010, whose decision 3 on the seed is amended, with its row in the index;
  - `AGENTS.md`: the rule of the development switches and a new rule for `.env`, the commands, and the conventions of the tests.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 1,659 tests in 101 files pass.
- `npm run check:mutations`: 14 of 14 mutations rejected.
- By hand, on the build and the development runner:
  - `npm run dev` with a copy of `.env.example` loads it, warns about `TLS_MODE=off`, `DB_SSL_MODE=disable` and the development secret, and answers `GET /health`. A database setting in the shell wins over the file.
  - `npm start` next to that `.env` ignores it and refuses to start, because `DB_HOST`, `DB_NAME` and `DB_USER` are missing.
  - `node dist/src/main.js` without `NODE_ENV` but with `TLS_MODE=off`, `AUTH_DISABLED=true` and `DB_SSL_MODE=disable` refuses all three, with the new message.
- Node's parser and `dotenv` 18 read `.env.example` the same: 45 values, none different. They also agree on an inline comment, double, single and multi-line quotes, an `export` prefix and surrounding spaces.
- The known consumers were checked before the change and recorded on [#241](https://github.com/SynArch-NL/HealthyData/issues/241). Their stacks run HD's reference image under `production`, with `TLS_MODE=required` and `DB_SSL_MODE=verify-full`, so none of them needed a change first.
- Review before ready: three reviewers, one for each lens (correctness and edge cases, security, tests and documentation), then a fourth who tried to refute each finding. Two P2s, six P3s and a nit stood; all are fixed here:
  - P2: `npm run dev` crashed on Node 22 without a `.env` (above).
  - P2, downgraded to P3: rule 7 of the authentication plan still tied production to `NODE_ENV=production`.
  - P3: `README.md` (`AUTH_DISABLED`) and `docs/api/api-layer.md` (`TLS_MODE=off`) still said "refused when `NODE_ENV=production`".
  - P3: the new rule in `AGENTS.md` claimed more than its tests checked. A loader in `src/`, such as `process.loadEnvFile`, passed them; a test of `tests/development-env.spec.ts` now covers `src/` and `scripts/`.
  - P3: ADR 0011 said an empty `NODE_ENV` used to start with the switches. The old schema refused it.
  - P3: ADR 0011 and these remarks described a `.env` copied "before `.env.example` set `NODE_ENV`". `.env.example` has always set it.
  - P3: a comment in `tests/seed-script.spec.ts` contradicted `package.json`.
  - P3: ADR 0010's decision on the seed did not point to ADR 0011.
  - Nit: a long line in `.env.example`.
  - Refuted: that the configuration warnings, "refused in production", need new words. Unset counts as production.

## Remarks

- A `.env` without `NODE_ENV` makes `npm run dev` refuse `TLS_MODE=off`. The message names `NODE_ENV`; add `NODE_ENV=development` to that `.env`.
- `npm run dev` needs a `.env` and names it when it is missing; set the variables in a `.env`, not only in the shell.
- Where no `.env` exists, Node notes that it continues without one when `npm run seed` starts. The stack's `tools` service prints that line on every start.
- The suites get `NODE_ENV=test` from Vitest when the shell sets none. A shell with `NODE_ENV=production` makes them fail, which `AGENTS.md` now says.
