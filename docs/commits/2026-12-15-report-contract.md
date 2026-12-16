# Validation reports and validation errors have one bounded, documented contract

## Summary

Issue [#129](https://github.com/SynArch-NL/HealthyData/issues/129). A validation report had no upper bound (100,000 results gave a `400` body of about 100 MB), printed every path as its predicates, counted values by lexical form, gave the resolved route the `conforms` of the whole dataset, left `TargetClassMismatch` without the fields of a result, and set `retryable` at some places and not others; the worker passed any error code through. The report now has one contract, used on every route, with a bounded number of results, and every `503` of the validation layer carries `code` and `retryable`.

## Changes included

- `src/validation/shacl/core-worker-source.ts`:
  - A report holds at most `SHACL_MAX_REPORT_RESULTS` results and `REPORT_MAX_CHARACTERS` (4,000,000) characters of results as JSON, nested details included, since a shape's `sh:message` and an IRI have no limit of their own. Violations come before warnings, and results are sorted by focus node, shape, path, component and value (which orders them and is not reported), so that a cut report keeps the same results in full and in incremental validation. A report that was cut has `truncated: true`. `valid` and `conforms` count every result.
  - `path` keeps its operators in SPARQL property path syntax with full IRIs. A predicate path stays the bare IRI.
  - `actualCount` counts terms by kind, value, language and datatype.
  - With a subject (the resolved route), the worker reports that subject's results only, and takes `valid` and `conforms` from them.
  - An error other than `InvalidShapesGraph` is a `ValidationEngineFailure`, so a Node error code no longer reaches a client.
  - The result codes come from `REPORT_CODES`.
- `src/validation/shacl/validation-errors.ts` (new):
  - `REPORT_CODES`, the one list of result codes, which the worker receives with its source.
  - `validationUnavailable`, which builds every `503` of the validation layer with `code` and `retryable` (`false` for all three codes).
- `src/validation/shacl/core-validation.service.ts`, `core-dataset.ts`:
  - The `503`s go through `validationUnavailable`. An engine failure answers with a fixed message and logs the engine's own, which can name paths of the installation. A worker that exits without an error, stopped from outside, gives a retryable `ValidationEngineFailure`.
  - A worker that runs out of its heap (`ERR_WORKER_OUT_OF_MEMORY`) answers `ValidationResourceLimit`.
  - `resolved` takes the worker's verdicts for the subject.
  - `TargetClassMismatch` has `sourceShape`, `focusNode`, `expectedClass`, `severity`, `details`, and the report has `conforms` and `warnings`.
  - The capabilities report `maxReportResults`.
- `src/validation/env.schema.ts`, `.env.example`: `SHACL_MAX_REPORT_RESULTS`, default 1,000, between 1 and 100,000.
- `src/api/validation/validation.contracts.ts`, `validation.controller.ts`, `src/api/triples/triple-transaction.controller.ts`:
  - `ShapeValidationResponseDto` has `truncated` and describes `path`, `actualCount` and `conforms`.
  - The audit and the transaction's `validation` go through `toShapeValidationResponseDto`, as the subject routes do.
- `src/validation/shacl/validation.exception.ts`, `src/common/errors/http-error.util.ts`, `src/common/filters/all-exceptions.filter.ts`: the `400` of a write carries `truncated`. `resolveErrorDetails` moves to `http-error.util.ts`, so a best-effort batch item's error carries the report (`errors`, `appliedShapeIds`, `truncated`) and a `503`'s `code` and `retryable`, as a whole request's error does (`TripleBatchItemError`, `TripleBatchItemErrorResponseDto`).
- `src/validation/shacl/validation.types.ts`: `ShapeValidationErrorCode` takes its codes from `REPORT_CODES`.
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
- `tests/report-contract.e2e-spec.ts` (new), in both validation modes, with the limit at 2: the `400` of a write is cut, marked and in the order of the focus nodes; a dry run's report is cut and marked; a best-effort item carries its report; the audit has the contract.
- `tests/validation/report-contract.spec.ts`, also: the character bound with a long `sh:message`, the order of a cut report against the engine's, the fixed message of an engine failure, and a stopped worker as retryable.
- `tests/validation/worker-heap.spec.ts`: the capabilities list `maxReportResults`.
- Documentation:
  - `docs/api/api-layer.md`: the section "Validation reports", with the contract, the result codes and the errors with their `retryable`.
  - README, "SHACL Core validation"; AGENTS.md, "SHACL validation".
  - A row in the decision index for the choices below.

## Verification

- On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite.
- Mutation checks: counting values by kind and lexical form only makes the `actualCount` test fail; reporting every subject's results on the resolved route makes the `conforms` test fail; keeping the engine's order makes the order test fail.
- Own review before ready, with reviewers for correctness, security, and tests and documentation, then a refutation of each finding. Fixed: the bound limited the number of results but not their size (P2, a long `sh:message` repeated in every result); a best-effort batch item's error had no `code`, `retryable` or report (P2); a cut report kept results in the engine's order, which differs between the modes (P3); an engine failure passed the engine's message, which can name paths of the installation (P3); a worker stopped from outside was not retryable (P3); the README described the `400` as the full contract, `ShapeValidationErrorCode` repeated the codes, the HTTP routes were untested, and this note named no review and wrote paths with prefixed names in angle brackets (P3). The external review found that results of one constraint on one focus node still kept the engine's order; the value now breaks the tie, and a test stores two values in both orders (without the tie-breaker it fails). A second external review found that the length budget left out each result's `details` key and the comma between results, so a report could pass 4,000,000 characters without the marker; they are counted now, and a test fills the budget with 1,100 results (without them it fails). Kept: the heap mapping and a Node error code from the worker have no test (Remarks).

## Remarks

- **The value is not returned.** The issue asked for a recorded choice. A report reaches the client and often its logs, which must not hold the data. The focus node and the path find the value.
- **No `503` of the validation layer is retryable.** The issue named a timeout, after which a new worker would run a retry. But a request's time starts when the worker takes it, not while it waits in the queue. So the same request against the same data and shapes takes the same time and memory again, and an engine failure on the same input fails again. The waits of the database layer stay retryable.
- **The path is a breaking change for paths with operators and for sequences.** `[sh:inversePath ex:p]` was the IRI of `ex:p` and is now `^<https://example.org/p>`, with the full IRI in angle brackets. A sequence was `https://example.org/p/https://example.org/q` and is now `<https://example.org/p>/<https://example.org/q>`. A predicate path, the only kind the legacy JSON shapes have, is unchanged.
- **Response schemas.** The OpenAPI document still lacks the response schemas of most routes (#130). `ShapeValidationResponseDto` is now the declared response of the audit too.
- **Not exercised by a test:** the heap refusal (running a worker out of its heap takes a dataset that makes the suite slow; the mapping of `ERR_WORKER_OUT_OF_MEMORY` is a single branch, and the review confirmed the code on Node 22 and 24), and a worker error with a Node error code, which no input provokes; the worker's catch passes no code but `InvalidShapesGraph`.
