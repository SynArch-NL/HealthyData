# Every operation declares its responses and its errors

## Summary

The OpenAPI document serves client generation, contract tests and mock servers (`docs/api/api-layer.md`, "Swagger And OpenAPI"), but it was thinner than the API ([#130](https://github.com/SynArch-NL/HealthyData/issues/130)). `GET /health`, `POST /triples/transaction` and `GET /validation/capabilities` had no success schema, no operation declared `409`, `413`, `415` or `503`, and the error payload had no schema. A value of `dtTypedLiteral` carried a field `datatype` that `TripleValueResponseDto` did not declare. `includeMetadata` defaulted to `true` on the `GET /triples` routes and to `false` on `POST /triples/subjects/search`, and was parsed in four places. A commit of a transaction returned the hash from before it and no ids of what it inserted, and a refused all-or-nothing batch gave the message of the failing item without its position.

Every operation now declares its success response and the error statuses it can answer, each with one error payload, `ErrorResponseDto`. `includeMetadata` has one default, `true`, and one parser on every route that reads triples. `datatype` is declared. A commit also returns the ids of its inserted triples and the hash of the touched subject graphs after it, and a refused all-or-nothing batch names the failing item by its `index`. These follow the owner's decisions of 2026-12-20 on the issue.

## Changes included

- **The error payload.** `src/common/errors/error-response.dto.ts` (new): `ErrorResponseDto`, with what the exception filter writes: `statusCode`, `message`, `method`, `path` and `timestamp` always; `code`, `retryable`, the report's `errors` (validation results, by a reference to `ValidationErrorDto`), `appliedShapeIds` and `truncated`, and `index` where they apply. The payload has no `error` field, so the DTO declares none.
- **The error statuses.** `src/api/error-responses.ts` (new): `ApiErrorResponses`, which declares the error statuses of an operation with their descriptions and the error payload, and the texts that several routes share (`413` and `415` of a body, the `503` of the database and of the validator). The controllers declare them per route, derived from the code:
  - `400` on every protected route, as an invalid `x-on-behalf-of` answers it before the handler;
  - `404` on `GET /triples/:tripleId` and on the three routes under `/validation/subjects/:subjectValueListId`, whose subject must exist;
  - `409` on `POST /triples/transaction`: a missing or repeated triple id, or a stale hash;
  - `413` and `415` on every `POST`: Fastify parses the body of a `POST` before the handler, also of `POST /validation/dataset` and the resolved route, which read none; it does not parse the body of a `GET`;
  - `503` on every operation: the waits and the lost connection of `DatabaseService`, the validation layer's codes on the routes that validate, `ValidationResourceLimit` on the shapes route with `includeGraph=true`, and `Database is unavailable` on `GET /health`.

  `@RequireScopes` gives its `401` and `403` the error payload as well.
- **Response DTOs.**
  - `src/api/health/health.contracts.ts` (new): `HealthResponseDto` and its parts (database with its TLS, authentication, TLS), each implementing the domain's type of the same part; the expiries are nullable.
  - `src/api/validation/validation.contracts.ts`: `ValidationCapabilitiesResponseDto` with `ValidationLimitsResponseDto` and `StoredShapesResponseDto` (`validation` `incremental`, `full` or `unknown`, and `reason`).
  - `src/api/triples/triples.contracts.ts`: `TripleTransactionResponseDto` and `toTripleTransactionResponseDto`, one DTO for a dry run and a commit.
- **The commit of a transaction** (`TripleService.mutateTriples`, its result type `TripleTransactionResult` in `triple.types.ts`): a commit returns `insertedTripleIds`, the id of the triple of each insert in the order of `insert`, and `stateHash`, the hash of the touched subject graphs read again after the writes and the validation, in the same transaction and with the same function as the dry run's hash. `expectedStateHash` stays: a dry run's hash, or the one the commit sent. The read of the touched graphs is one private method, `touchedGraphs`, for the hash before and after the writes.
- **The index of a refused all-or-nothing batch.** `createAllOrNothingBatch` passes the position of the first item that failed before anything is written; `resolveErrorDetails` carries `index` into the payload. A SHACL violation is a verdict on the dataset as written and has no index.
- **`includeMetadata`.** One default, `TRIPLE_DEFAULT_INCLUDE_METADATA` (`true`), and one parser, `resolveIncludeMetadata`, for `GET /triples`, the subject routes and the subject search; the search changes from `false` to `true`. The two query DTOs share one transform, `queryBoolean` (`src/validation/query-boolean.transform.ts`, new), which takes `true` and `false` in any case as before; the search's body takes a JSON boolean, as before. `null` gives the default, and the mapper refuses another value, as a second line behind the pipe.
- **`datatype`** is declared in `TripleValueResponseDto`: the absolute IRI of the datatype of a value of `dtTypedLiteral`, present on such a value only, with `includeMetadata=false` too. The response does not change.
- **`limit`.** Its descriptions say that it is the page size in triples on `GET /triples` and the subject reads, and the number of subjects on the subject search, in the request and in the response DTOs.
- **Tests.**
  - `tests/auth/openapi-security.spec.ts`: the list of operations without a success schema under #130 is gone. New: a table of the error statuses of each operation, compared with the document, and every error response with the error payload; the payload of the filter for an exception with every detail has exactly the fields of `ErrorResponseDto`, and its required fields are the five it always writes; every reference of the document resolves; `includeMetadata` has the default `true` wherever it is a parameter or a property; `datatype` is declared and optional.
  - `tests/core-transaction.e2e-spec.ts`: the dry run and the commit compared whole with `toEqual`; the inserted id reads the inserted triple; a dry run of the next change to the subject returns the commit's `stateHash`, which differs from its `expectedStateHash`; a triple inserted twice has its id twice; the `400` of a batch that violates a shape has the report and no `index`.
  - `tests/triples-api.e2e-spec.ts`: the index of an invalid value, a literal subject, a triple in the reserved namespace and the first of two failing items, with nothing written; the subject search returns the RDF term fields without `includeMetadata`, and leaves them out with `false`; `datatype` with and without `includeMetadata`.
  - `tests/triples.request-mapper.spec.ts`: the default and the parser of `includeMetadata` on the three routes.
  - Compared with `toEqual` instead of `toMatchObject`, so that a field the DTO does not declare fails: the value objects in `triples-api`, `auth`, `input-styles`, `language-tags` and `literal-nodes`; the transaction's responses; `GET /health` (`health.e2e-spec.ts`), its `503` included; the capabilities (`core-incremental.e2e-spec.ts`) and `storedShapes` (`incremental-orchestration.e2e-spec.ts`).
- **Documents.** `docs/api/api-layer.md`: `includeMetadata` per route, `datatype`, the batch's `index`, the transaction's response, the error payload and which operation answers which status, and the OpenAPI section. The README (the batch, the search, the transaction, the document). `AGENTS.md`: the rules row on the success schema now covers the error statuses and names its test.

## Verification

- The full check: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 1,988 tests passed, 115 files; `npm run check:mutations`: 16 of 16 mutations rejected (their lines in `triple.service.ts` are unchanged).
- The document as it is published, built without a database as `tests/auth/openapi-security.spec.ts` builds it: 14 operations, each with a success schema and its error statuses, 36 schemas.
- The statuses were checked against the application, through `app.inject` with a stubbed database: a `GET` with an unsupported media type, a body above the limit or broken JSON answers `200` (its body is not parsed), `POST /validation/dataset` answers `415`, `413` and `400`, an invalid `x-on-behalf-of` answers `400` on a `GET` and a `POST`, and `GET /health` answers none of them.

**The tests fail without the change.** Each change was undone on a copy of its file, the file restored afterwards:

| Undone | Fails |
| --- | --- |
| the success schema of `GET /health` | `gives every operation a schema for its success response` |
| the `409` of the transaction; the error payload of the `403` | `lists the error statuses of each operation, each with the error payload` |
| `index` in `ErrorResponseDto` | `declares every field of the error payload, and requires those it always has` |
| the reference of `errors` to a schema of another name | `refers only to schemas that it declares` |
| the search's default `false` in its DTO | `gives includeMetadata one default, true, …` |
| `datatype` in `TripleValueResponseDto` | `declares the datatype IRI of a typed literal value, …` |
| `stateHash` as the hash from before the commit | `previews without writing, replaces exact triples and rejects stale hashes` |
| the commit without `insertedTripleIds` | that test and `writes a triple that a commit sends twice once` |
| a field more in `GET /health`; in the capabilities | the two `toEqual` tests |
| a field more in every triple's object | 24 tests in the five e2e files of the value objects |
| the batch without `index` | `writes nothing of an all-or-nothing /triples/batch with a malformed item` and `names the item that refuses …` |
| an `index` on every error | `rejects invalid candidates and rolls back all-or-nothing writes` |
| the search's default `false` in the mapper | `returns the RDF term fields of a subject search by default, …` and the mapper test |
| the mapper's old fallback to `true` for another text | the mapper test |

- **Own review:** the independent review of "Review before a pull request is ready" follows before the pull request is marked ready; its outcome is recorded here.

## Remarks

- **The response of `POST /triples/subjects/search` changes for a client that omits `includeMetadata`:** its values now carry `rdfTermType`, `rdfDatatype` and `rdfTerm`, as the `GET /triples` routes have always returned them. A client that sends the flag notices nothing.
- **Additive changes.** A commit of `POST /triples/transaction` returns `insertedTripleIds` and `stateHash` beside the fields it had; the error payload of a refused all-or-nothing batch gains `index`. Nothing is removed or renamed.
- **The OpenAPI document changes:** new schemas (the error payload, health, capabilities, the transaction's response), the error statuses of each operation, `datatype`, the default of the search's `includeMetadata`, and descriptions. Consumers that keep a contract snapshot of it regenerate it.
- **Decisions this change took.**
  - `index` is set where one item refuses the batch before anything is written: an invalid value or term, a literal subject or predicate, a triple in the reserved namespace. A SHACL violation judges the dataset as written; its results name focus nodes, which need not be one item's subject, so it has no `index`. The `400` of the `ValidationPipe`, which names an item's field by its path (`items.1.subject …`), has none either.
  - The listed statuses are those HD answers with its payload: `408` and `431`, which Node answers, and a `500`, which every route can answer on a fault, are not listed.
  - `400` is listed on every protected operation, also where only an invalid `x-on-behalf-of` gives it, and `413` and `415` on the `POST` routes without a body, as Fastify answers them there.
  - The commit reads the touched subject graphs a second time, after its writes, for `stateHash`: the same reads as the hash before the writes, the whole dataset only for a literal subject that cannot be looked up by its value.
- **Found, not changed.**
  - `SubjectValidationGraphValueDto`, the values of `GET /validation/subjects/:id/shapes` with `includeGraph=true`, does not declare `datatype`, which a value of `dtTypedLiteral` carries there as well.
  - The `400` of a transaction whose insert is refused has no `index`; the issue asks it of the batch only.
