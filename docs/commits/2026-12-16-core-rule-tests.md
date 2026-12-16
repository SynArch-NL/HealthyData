# Core rules that a removed line did not break get a test

## Summary

Issue [#135](https://github.com/SynArch-NL/HealthyData/issues/135). The quality review of 2026-11 applied small changes to the core, and ten of them left every test green. Each rule named in the issue now has a test that fails when the rule is removed, and the ranges of the bounded integer types exist once. HD's behaviour does not change.

Two rules had gained a test since the review, so this change adds none for them: the `listSubjects` parameter of `touchesStoredShapes` ("refuses lists under path operators and the steps of sequences without shapes:write" in `tests/auth.e2e-spec.ts`), and the page boundary of the subject search ("finds complete subject graphs that match all generic RDF patterns" in `tests/triples-api.e2e-spec.ts`).

## Changes included

- `src/domain/lexical/integer-ranges.ts`: the ranges of `xsd:short`, `xsd:int` and `xsd:long`. The API's parsers (`triple-rdf-lexical-parsers.ts`) and the storage mapping (`one-db-value.mapping.ts`) each had a copy and now import them, so a change of one can no longer hide behind the other's check.
- `tests/core-rules.e2e-spec.ts`: a commit of `POST /triples/transaction` without `expectedStateHash` answers `400` and writes nothing; a page of `GET /triples` with exactly `limit` items has no `nextCursor`.
- `tests/dataset-triple-limit.e2e-spec.ts`: `SHACL_MAX_DATA_TRIPLES` with full validation. Writes up to the limit are accepted and the next one answers `503`; a store above the limit gets no verdict on a part of it, from the audit, the two subject routes or a dry run that deletes.
- `tests/bounded-datatypes.e2e-spec.ts`: through `POST /triples`, the smallest and largest `xsd:short`, `xsd:int` and `xsd:long` are stored and the values next to them answer `400`, in each input style; the lexical forms of those types, `xsd:decimal` and `xsd:float`.
- `tests/validation-verdicts.e2e-spec.ts`: a failing case for `POST /validation/dataset`, `POST /validation/subjects/:id` and `.../resolved`; for the JSON shape, each constraint with a shape that the subject meets and one that it does not.
- `tests/validation/worker-recovery.spec.ts`: after a timeout, a stopped worker and a crash, the same service validates again in a new worker, also for a validation that waited behind the timeout, and the thread that timed out is stopped.
- `tests/validation/shape-refusals.spec.ts`: each refusal of the worker's shape check with a shape that only that branch refuses, and its message. The branches that `property-paths.spec.ts` and `shacl-core-deviations.spec.ts` already check by message are not repeated.

## Verification

Each change below was applied alone to the new tests and reverted.

| Change | Failing test |
| --- | --- |
| The check of a missing `expectedStateHash` removed | `core-rules`: "answers 400 without expectedStateHash and writes nothing" |
| `>` to `>=` for `hasMore` of `GET /triples` | `core-rules`: "of GET /triples is the last one, …" |
| The limit check of `CoreDatasetRepository.read` removed | `dataset-triple-limit`: "gives no verdict on a part of a store above the limit" |
| `>` to `>=` in that check | `dataset-triple-limit`: "accepts writes up to the limit and refuses the one above it" |
| Each of the six range constants moved by one, in both directions (12 changes) | `bounded-datatypes`: "stores the smallest/largest value …" or "answers 400 for the value below/above …" of that type |
| The lexical check of the integer, decimal or float parser removed (4 changes) | `bounded-datatypes`: "answers 400 for …, which is no …" |
| `explicit()` translates no property, or leaves out `class`, `datatype`, `nodeKind`, `minCount`, `maxCount`, `in`, the language or the term kind of an `in` value (9 changes) | `validation-verdicts`: the case of that constraint |
| `TargetClassMismatch` with `valid: true` | `validation-verdicts`: "a subject of another class than targetClass" |
| `resolved()` always valid, or with the results of every subject | `validation-verdicts`: "POST /validation/subjects/:id/resolved, …" |
| The worker always answers `valid: true` | `validation-verdicts`: 13 tests, of all three routes |
| A timeout keeps the worker, or does not stop it | `worker-recovery`: "is stopped and replaced after a timeout, …" |
| An error or an exit keeps the worker, or an exit is not handled | `worker-recovery`: "is replaced after it crashes …" or "is replaced after it is stopped …" |
| An error of the worker is not handled | `worker-recovery`: the run fails on the uncaught exception |
| Each of the 40 refusals in `core-worker-source.ts` removed, and with another message (80 changes) | `shape-refusals`, `property-paths`, `shacl-core-deviations` or, for the takeover of list triples, `auth.e2e` |

On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite.

## Remarks

- Without the check in `CoreDatasetRepository.read`, most routes still answer `503`, because `CoreValidationService.validate` counts the triples it receives. A dry run that deletes and the explicit route did not: they judged the first triples of the store. The test covers those two.
- `DATABASE_ID_MAX` (`src/validation/database-id.validator.ts`) equals the largest `xsd:long` and stays separate: it is the range of a OneDB id, not of a datatype.
- The refusal "Malformed RDF list at …" ends with the hash that labels the node in the worker rather than the node's IRI, so its tests do not assert the end of the message.
