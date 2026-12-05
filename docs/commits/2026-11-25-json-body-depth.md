# A request body nested too deeply answers 400

## Summary

Issue [#171](https://github.com/SynArch-NL/HealthyData/issues/171). A JSON body nested about ten thousand levels deep answered `500` "Internal server error". The global `ValidationPipe` (class-transformer and class-validator) walks a body recursively, and ran out of stack before any validator or request mapper ran. The caller's mistake was reported as HD's, and logged as an error.

A `preValidation` hook now refuses a body that nests more than 32 levels of objects and arrays (`MAX_BODY_DEPTH`). It answers `400` "Request body is nested too deeply: at most 32 levels of objects and arrays are allowed". The hook runs after Fastify has parsed the body and before any guard, pipe or handler, on every route. It walks the body with a work list, not recursion, and logs the refusal as a warning with the code `HD_BODY_TOO_DEEP`, as the requests that Fastify refuses are logged. HD's deepest body, an explicit shape whose property has an `in` list, nests six levels.

## Changes included

- `src/common/json-depth.ts` (new):
  - `MAX_BODY_DEPTH`.
  - `nestsDeeperThan`: a depth-first walk with one frame per level of the current path, so neither the stack nor the memory it uses grows with the size of the body.
  - `limitBodyDepth`, the hook. It logs through `logRefusedRequest` and throws a `BadRequestException`, which the global filter answers with HD's error payload.
- `src/app.setup.ts`: `configureHttpApp` registers the hook, so the app, its tests and `npm run dev` all have it.
- `tests/common/json-depth.spec.ts` (new): the walk. It covers scalars, the limit and one level past it, arrays and objects, a wide body, the last of many branches past the limit, and a million levels without running out of stack.
- `tests/json-body-depth.e2e-spec.ts` (new), through the app:
  - The steps of the issue, and a body one level past the limit on `POST /triples/batch`, `POST /triples` and `POST /triples/transaction`. Each answers `400` with HD's payload, a warning with the code and no error line.
  - A body at the limit, which the route's own validation judges.
  - A valid batch, which still writes.
- `docs/api/api-layer.md` ("Error handling") and README (the body limit): the limit, and where it is checked.

## Verification

- With `main`'s code the new test reproduced the issue: ten thousand levels answered `500`, and the four refusal cases failed.
- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16: 75 files, 820 tests.
- **Memory of the walk.** On a body of 2.7 million empty arrays (7.7 MiB), a first version that kept a list of every container it had seen added 185 MB of heap and took 178 ms. The walk with one frame per level adds 10 MB and takes 45 ms.
- Each of these changes, applied alone, makes tests of the new files fail:
  - the hook not registered (4 tests);
  - `>=` instead of `>` at the limit (3);
  - the walk that skips objects (7);
  - no warning line (4).

## Remarks

- The limit is a constant: no body of HD comes near it. Request bounds as configuration are the decision of #151.
- **Own review:** one reviewer for correctness, edge cases and security, one for tests and documentation, and each finding then checked by a separate refuter. Two findings were confirmed and fixed:
  - the first walk kept a list as wide as the body, now one frame per level;
  - its unit tests were in the e2e file, and now have a spec of their own.

  A third finding, that the test did not prove the walk free of recursion, was refuted: a recursive walk with the same early exit recurses at most 33 levels. The test's title says what it proves.
