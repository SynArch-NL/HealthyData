# The TLS smoke test checks DTO validation in npm run dev

## Summary

Issue [#113](https://github.com/SynArch-NL/HealthyData/issues/113). The global `ValidationPipe` finds a DTO through decorator metadata. The tests check the metadata as SWC emits it, and `npm run check:build` (#110) checks the `tsc` build. Nothing checked `npm run dev` (`@swc-node/register`), which is how the Docker stack starts HD, so also the stack the TLS smoke test runs against in CI.

`npm run smoke:tls` now sends `GET /triples?limit=1&unknown=1` with the client's credential and expects the pipe's 400 (`property unknown should not exist`). Without the parameter metadata, the pipe sees no DTO and lets the request through, and the request mapper, which reads only the fields it knows, answers 200.

## Changes included

- **`scripts/smoke-tls.ts`:** `checkDtoValidation`, run after the authentication checks in every client-certificate mode. Under `required` it authenticates with the client certificate, otherwise with the bearer credential. The header lists the new check.
- **`docs/api/api-layer.md`:** `npm run dev` is now guarded by the TLS smoke test, no longer "no automated check".
- **`README.md`:** the description of `npm run smoke:tls` names the new check.
- **`AGENTS.md`:** the convention on DTO parameters names `npm run smoke:tls` next to the other two checks.

## Verification

- **Against HD's Docker stack,** started locally as CI starts it (a disposable project, the development client):
  - with client certificates `optional` and `required`, every check passes, the new one with `400: property unknown should not exist`;
  - with a preload in the `api` container that drops only `design:paramtypes`, HD starts healthy and every other check passes, but the new one fails: `GET /triples with an unknown query field answers 400 from the ValidationPipe (200: undefined)`;
  - with `emitDecoratorMetadata` off in `tsconfig.json`, HD does not start at all, and the smoke test fails at its first request.
- **Own review** (correctness and edge cases; security; tests and documentation, which ran the stack in the same four variants; then a reviewer who tried to refute each finding). Five findings, all P3 or smaller, fixed here: the script's header listed the check among the client-certificate checks, and the README listed it only for the `optional` run in CI and not among the checks of `npm run smoke:tls`; AGENTS.md named only the other two checks; a body that is not JSON is now cut at 200 characters, as elsewhere in the script. Three findings were refuted.
- **`npm run typecheck`** passes, and the full suite passes against a temporary PostgreSQL 16 through `npm run test:integration` (54 files, 505 tests).

## Remarks

- **Losing all decorator metadata already stopped the stack:** `@nestjs/swagger` builds the OpenAPI document from the type metadata of the DTO properties, and without it fails at startup (`[TripleResponseDto] A circular dependency has been detected (property key: "tripleId")`), so HD does not start. The new check covers the quieter case: HD starts, but the parameter types are missing, and the pipe validates nothing.
- **The request reads only:** the development client holds every scope, but the check needs only `triples:read`, so it also works with `HD_SMOKE_CREDENTIAL` set to a client that may only read.
