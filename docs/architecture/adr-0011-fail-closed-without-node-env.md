# ADR 0011: HD runs as production unless NODE_ENV says otherwise, and loads `.env` only in its development commands

- Status: accepted (2026-11-24; completed 2026-12-18; built 2026-12-19)
- Date: 2026-12-19
- Related: [README, "Running HD outside the development stack"](../../README.md#running-hd-outside-the-development-stack), `src/validation/env.schema.ts`, `.env.example`, [ADR 0010](adr-0010-reference-production-image.md), [authentication plan, "Coordination with consumers"](authentication-implementation-plan.md#coordination-with-consumers), [#131](https://github.com/SynArch-NL/HealthyData/issues/131), [#132](https://github.com/SynArch-NL/HealthyData/issues/132)

## Context

Every refusal that keeps a development setting out of a real environment depended on `NODE_ENV` being exactly `production`, and `NODE_ENV` defaulted to `development`.

- A deployment that did not set `NODE_ENV` started with `TLS_MODE=off`, `AUTH_DISABLED=true`, `DB_SSL_MODE=disable` or `require`, or the public secret of the development client. It logged a warning and served.
- `src/main.ts` and `scripts/seed.ts` imported `dotenv/config`. In every environment, a `.env` in the working directory therefore filled in every variable that was not set, a developer's development switches included. HD's Docker stack had to set `DOTENV_PATH=/dev/null` to keep such a file out ([#132](https://github.com/SynArch-NL/HealthyData/issues/132)).
- Since [ADR 0010](adr-0010-reference-production-image.md) the reference image sets `NODE_ENV=production`. A deployment that starts the build another way had no such guard.

## Decision

1. **HD runs as production unless `NODE_ENV` is `development` or `test`.** An unset or empty `NODE_ENV` counts as `production`; an empty one used to stop HD at startup. The development switches need an explicit `NODE_ENV=development` or `test`; otherwise HD refuses to start and names the variable. The switches are `TLS_MODE=off`, `AUTH_DISABLED=true`, `DB_SSL_MODE=disable` or `require`, and the public secret of the development client. `npm run seed` needs `development` or `test` too.
2. **HD loads no `.env` by itself.** `dotenv` is removed. `npm run dev` loads `.env` with Node's own `--env-file=.env` and needs one, and `npm run seed` loads it with `--env-file-if-exists=.env` when it exists. A variable that is set wins over the file, as before. `npm start`, the reference image and the test suites load no file.

## Consequences

- A development setup sets `NODE_ENV` explicitly:
  - `.env.example` sets `development`;
  - Vitest sets `test` for the suites;
  - the stack's `tools` service sets `development`.
- A `.env` without `NODE_ENV` makes `npm run dev` refuse `TLS_MODE=off`, with a message that names `NODE_ENV`.
- `npm run dev` needs a `.env`: Node 22's watch mode cannot watch a missing env file and crashes, so `--env-file` refuses one that is missing and names it.
- A deployment that runs `npm start` or `node dist/src/main.js` reads its settings from its environment only. A `.env` next to it is ignored, and the stack needs no `DOTENV_PATH`.
- Where no `.env` exists, Node notes that it continues without one when `npm run seed` starts. The stack's `tools` service prints that line on every start, because the image holds no `.env`.
- Node's parser reads `.env.example` as `dotenv` did: the same 45 values. It also agrees on comments, quotes, multi-line values and an `export` prefix.
- The known consumers were checked before the change ([#241](https://github.com/SynArch-NL/HealthyData/issues/241)). Their stacks run the reference image under `production` and use no development switch, so none of them needed a change first.

## Options considered

- **Keep `development` as the default.** `/health` would report the environment, HD would log it at start, and the documents would state that a deployment must set `NODE_ENV=production`. Not chosen (decision of 2026-11-24): the secure state should be the one that needs no action.
- **Keep `dotenv` and load `.env` only when asked**, by a flag or a variable. Not chosen (decision of 2026-12-18): Node 22 loads an env file itself, and HD has one dependency less.
