# Validation reports and validation errors have one bounded, documented contract

## Summary

Issue [#129](https://github.com/SynArch-NL/HealthyData/issues/129). A validation report had no upper bound (100,000 results gave a `400` body of about 100 MB), printed every path as its predicates, counted values by lexical form, gave the resolved route the `conforms` of the whole dataset, left `TargetClassMismatch` without the fields of a result, and set `retryable` at some places and not others; the worker passed any error code through. The report now has one contract, used on every route, with a bounded number of results, and every `503` of the validation layer carries `code` and `retryable`.

## Changes included

- `src/validation/shacl/core-worker-source.ts`:
  - A report holds at most `SHACL_MAX_REPORT_RESULTS` results, nested details included. Violations come before warnings; a report that was cut has `truncated: true`. `valid` and `conforms` count every result.
  - `path` keeps its operators in SPARQL property path syntax with full IRIs. A predicate path stays the bare IRI.
  - `actualCount` counts terms by kind, value, language and datatype.
  - With a subject (the resolved route), the worker reports that subject's results only, and takes `valid` and `conforms` from them.
  - An error other than `InvalidShapesGraph` is a `ValidationEngineFailure`, so a Node error code no longer reaches a client.
  - The result codes come from `REPORT_CODES`.
- `src/validation/shacl/validation-errors.ts` (new):
  - `REPORT_CODES`, the one list of result codes, which the worker receives with its source.
  - `validationUnavailable`, which builds every `503` of the validation layer with `code` and `retryable` (`false` for all three codes).
- `src/validation/shacl/core-validation.service.ts`, `core-dataset.ts`:
  - The `503`s go through `validationUnavailable`.
  - A worker that runs out of its heap (`ERR_WORKER_OUT_OF_MEMORY`) answers `ValidationResourceLimit`.
  - `resolved` takes the worker's verdicts for the subject.
  - `TargetClassMismatch` has `sourceShape`, `focusNode`, `expectedClass`, `severity`, `details`, and the report has `conforms` and `warnings`.
  - The capabilities report `maxReportResults`.
- `src/validation/env.schema.ts`, `.env.example`: `SHACL_MAX_REPORT_RESULTS`, default 1,000, between 1 and 100,000.
- `src/api/validation/validation.contracts.ts`, `validation.controller.ts`, `src/api/triples/triple-transaction.controller.ts`:
  - `ShapeValidationResponseDto` has `truncated` and describes `path`, `actualCount` and `conforms`.
  - The audit and the transaction's `validation` go through `toShapeValidationResponseDto`, as the subject routes do.
- `src/validation/shacl/validation.exception.ts`, `src/common/filters/all-exceptions.filter.ts`: the `400` of a write carries `truncated`.
- `tests/validation/report-contract.spec.ts` (new):
  - the limit, in errors, warnings and nested details;
  - the default, the refusal of 0 and the capabilities;
  - the path of every operator and of a sequence;
  - `actualCount` with language tags and datatypes;
  - no value in a result;
  - `conforms` on the resolved route;
  - the fields of `TargetClassMismatch`;
  - `retryable` on a timeout, the triple limit and an engine failure that the worker reports.
- `tests/common/all-exceptions.filter.spec.ts`: the `400` passes `truncated` on.
- `tests/validation/worker-heap.spec.ts`: the capabilities list `maxReportResults`.
- Documentation:
  - `docs/api/api-layer.md`: the section "Validation reports", with the contract, the result codes and the errors with their `retryable`.
  - README, "SHACL Core validation"; AGENTS.md, "SHACL validation".
  - A row in the decision index for the choices below.

## Verification

- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite.
- Mutation checks: counting values by kind and lexical form only makes the `actualCount` test fail; reporting every subject's results on the resolved route makes the `conforms` test fail.

## Remarks

- **The value is not returned.** The issue asked for a recorded choice. A report reaches the client and often its logs, which must not hold the data. The focus node and the path find the value.
- **No `503` of the validation layer is retryable.** The issue named a timeout, after which a new worker would run a retry. But a request's time starts when the worker takes it, not while it waits in the queue. So the same request against the same data and shapes takes the same time and memory again, and an engine failure on the same input fails again. The waits of the database layer stay retryable.
- **The path is a breaking change for paths with operators and for sequences.** `[sh:inversePath ex:p]` was `ex:p` and is now `^<ex:p>` with the full IRI. A sequence was `ex:p/ex:q` and is now `<ex:p>/<ex:q>`. A predicate path, the only kind the legacy JSON shapes have, is unchanged.
- **Response schemas.** The OpenAPI document still lacks the response schemas of most routes (#130). `ShapeValidationResponseDto` is now the declared response of the audit too.
- **The heap refusal is not exercised by a test.** Running a worker out of its heap takes a dataset that makes the suite slow. The mapping of `ERR_WORKER_OUT_OF_MEMORY` is a single branch.
