# A request's arrays are counted against their maxima before their items are validated

## Summary

The arrays of a request have maxima of their own, each a setting (#151). The request mappers and the transaction route counted them, after the global `ValidationPipe` had transformed and validated every item of the body. Above a maximum that work was wasted, and it grew with the items: a best-effort batch of 200,000 minimal items, 16 MB, took 4.6 s and 863 MiB of heap to refuse in a test application on Node 22 with a body limit of 64 MiB ([#251](https://github.com/SynArch-NL/HealthyData/issues/251)).

A global pipe of the application, `RequestMaximaPipe`, now counts the arrays of a body before the `ValidationPipe` gets it: the `items` of a batch (and of a best-effort batch), the `insert` and `deleteTripleIds` of a transaction, the `patterns` of a subject search and their `objects` together, and the `properties` of a JSON shape and their `in` values together. A request above a maximum answers `400` with the maximum, with the message of today, and none of its items is validated. The same batch is now refused in 0.26 s with 49 MiB of heap, which parsing the body and checking its depth take; 20,000 items took 538 ms before and 22 ms now.

The status and the messages stay as they were. What a client can see is which refusal comes first: a body above a maximum whose items are also invalid used to get the `ValidationPipe`'s message about its items, and now gets the maximum's. The OpenAPI document does not change.

## Changes included

- `src/api/request-maxima.pipe.ts` (new): `RequestMaximaPipe`, which picks the checks of a body by its DTO class (`CreateTripleBatchDto`, `TripleTransactionDto`, `SubjectGraphSearchDto`, `ValidateSubjectAgainstShapeDto`) and runs them on the body as sent. It reads the lengths of the arrays, and the elements only of the patterns and properties, within their maximum, whose `objects` and `in` values count together. An array that is missing or of another type counts as empty and is left to the `ValidationPipe`; so is a `mode` that is not `best-effort`, whose batch the maximum of every batch bounds.
- `src/app.module.ts`: registers the pipe as `APP_PIPE`. Nest runs the global pipes of the modules before those that `configureHttpApp` adds with `useGlobalPipes`, the `ValidationPipe` among them; `src/app.setup.ts` says so beside it.
- `src/api/triples/triples.request-mapper.ts`: the checks the pipe and the mappers share, with the messages of today: `assertBatchMaxima`, `assertTransactionMaxima` and `assertSearchMaxima`, and `fieldOf` and `arrayOf`, which read a field of a body that has not been validated. `toCreateTripleBatchInput` and `toSubjectGraphSearchInput` call them, as their second line for a caller without the pipes.
- `src/api/validation/validation.request-mapper.ts`: `assertShapeMaxima`, which `toShapeDefinition` calls the same way.
- `src/api/triples/triple-transaction.controller.ts`: the route checks its maxima with `assertTransactionMaxima`.
- Tests:
  - `tests/request-bounds.e2e-spec.ts`: for each of the eight maxima, a body with one item above it and with 20,000 above it, every item one that the `ValidationPipe` refuses, answers `400` with the message of the maximum, and the `ValidationPipe` never gets the body. Its settings now include the maxima of the subject search.
  - `tests/request-maxima.pipe.spec.ts` (new): the pipe refuses an array of 2^32 − 1 elements above each maximum without reading an element, passes a body within its maxima on unchanged, and leaves to the `ValidationPipe` a field that is missing or no array, an element of another type, an unknown `mode`, another DTO and a parameter that is not the body.
- Documents: `docs/api/api-layer.md` (the step in the request flow, the batch limits, "Limits of a request" and "DTO validation") and the row of `AGENTS.md` on the arrays of a request DTO.

## Verification

- Reproduced on `main` at `941b4ea` before the change: the new test of `tests/request-bounds.e2e-spec.ts` failed, with the `ValidationPipe`'s message about `items.0.subject` instead of `items must contain at most 3 items`.
- Each new test fails without its change: the e2e test when the pipe is not registered (the `ValidationPipe` answers first), and the unit tests when `arrayOf` copies the array, which reads its elements.
- The timings in the summary come from a best-effort batch above its maximum of 100, sent with `app.inject` to the test application, once on `main` and once with the change.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` and `npm run check:mutations` pass.
- The independent review follows on the pull request.

## Remarks

- The checks of the mappers and the transaction route stay, as the second line for a caller without the pipes, as the conventions ask of a request mapper; they share their code and messages with the pipe.
- A new array whose maximum is a setting needs its check in `RequestMaximaPipe` as well as in its mapper; that is review only, as is the test of such an array.
