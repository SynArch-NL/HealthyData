# Every operation declares its responses and its errors

## Summary

The OpenAPI document serves client generation, contract tests and mock servers (`docs/api/api-layer.md`, "Swagger And OpenAPI"), but it was thinner than the API ([#130](https://github.com/SynArch-NL/HealthyData/issues/130)). `GET /health`, `POST /triples/transaction` and `GET /validation/capabilities` had no success schema, no operation declared `409`, `413`, `415` or `503`, and the error payload had no schema. A value of `dtTypedLiteral` carried a field `datatype` that `TripleValueResponseDto` did not declare, and so did the subject graph of `GET /validation/subjects/:id/shapes`, whose shape triples, report codes and shape ids the document described as strings, untyped objects or arrays of arrays. `includeMetadata` defaulted to `true` on the `GET /triples` routes and to `false` on `POST /triples/subjects/search`, and was parsed in four places. A commit of a transaction returned the hash from before it and no ids of what it inserted, and a refused all-or-nothing batch gave the message of the failing item without its position.

Every operation now declares its success response and the error statuses it can answer, each with one error payload, `ErrorResponseDto`. `includeMetadata` has one default, `true`, and one parser on every route that reads triples. `datatype` is declared, and the schemas of the validation routes' responses describe what they return. A commit also returns the ids of its inserted triples and the hash of the touched subject graphs after it, and a refused all-or-nothing batch names the failing item by its `index`. These follow the owner's decisions of 2026-12-20 on the issue.

## Changes included

- **The error payload.** `src/common/errors/error-response.dto.ts` (new): `ErrorResponseDto`, with what the exception filter writes: `statusCode`, `message`, `method`, `path` and `timestamp` always; `code`, `retryable`, the report's `errors` (validation results, by a reference to `ValidationErrorDto`), `appliedShapeIds` and `truncated`, and `index` where they apply. The payload has no `error` field, so the DTO declares none.
- **The error statuses.** `src/api/error-responses.ts` (new): `ApiErrorResponses`, which declares the error statuses of an operation with their descriptions and the error payload, and the texts that several routes share (`413` and `415` of a body, the `503` of the database and of the validator). The controllers declare them per route, derived from the code:
  - `400` on every protected route, as an invalid `x-on-behalf-of` answers it before the handler;
  - `404` on `GET /triples/:tripleId` and on the three routes under `/validation/subjects/:subjectValueListId`, whose subject must exist;
  - `409` on `POST /triples/transaction`: a missing or repeated triple id, or a stale hash;
  - `413` and `415` on every `POST`: Fastify parses the body of a `POST` before the handler, also of `POST /validation/dataset` and the resolved route, which read none; it does not parse the body of a `GET`;
  - `503` on every operation: the waits and the lost connection of `DatabaseService`, the validation layer's codes on the routes that validate, `ValidationResourceLimit` on the shapes route with `includeGraph=true`, and `Database is unavailable` on `GET /health`. On the three write routes it adds that a transaction that answers `503` is rolled back, unless the connection ended during its `COMMIT`, which the client cannot tell; `POST /triples` and an all-or-nothing batch with `includeItems` read the written triples after the commit, so their `503` can follow a committed write, and sending the same request again stores each triple once.

  `@RequireScopes` gives its `401` and `403` the error payload as well.
- **Response DTOs.**
  - `src/api/health/health.contracts.ts` (new): `HealthResponseDto` and its parts (database with its TLS, authentication, TLS), each implementing the domain's type of the same part; the expiries are nullable.
  - `src/api/validation/validation.contracts.ts`: `ValidationCapabilitiesResponseDto` with `ValidationLimitsResponseDto` and `StoredShapesResponseDto` (`validation` `incremental`, `full` or `unknown`, and `reason`). The schemas of the validation routes describe what they return: `ShapeTripleResponseDto` and `ShapeTermResponseDto` (new) for the items of `shapeTriples`, which the validator reads as `CoreTriple` (`id`, and terms of `type`, `value`, `datatype` and `language`); `datatype` and the `oneOf` of `rawValue` in `SubjectValidationGraphValueDto`; `appliedShapeIds` of a report as an array of strings; `code` of a result as a string, with a description.
  - `src/api/triples/triples.contracts.ts`: `TripleTransactionResponseDto` and `toTripleTransactionResponseDto`, one DTO for a dry run and a commit.
- **The commit of a transaction** (`TripleService.mutateTriples`, its result type `TripleTransactionResult` in `triple.types.ts`): a commit returns `insertedTripleIds`, the id of the triple of each insert in the order of `insert`, and `stateHash`, the hash of the touched subject graphs read again after the writes and the validation, in the same transaction and with the same function as the dry run's hash. `expectedStateHash` stays: a dry run's hash, or the one the commit sent. The read of the touched graphs is one private method, `touchedGraphs`, for the hash before and after the writes.
- **The index of a refused all-or-nothing batch.** `createAllOrNothingBatch` passes the position of the first item that passed the request's schema check and failed before anything is written; `resolveErrorDetails` carries `index` into the payload. A request that the `ValidationPipe` refuses has none: its message names the item by its path (`items.<n>.…`). A SHACL violation is a verdict on the dataset as written and has no index. The `500` of an unexpected error while HD maps an item carries the item's `index` too, which the documents say.
- **The details of the error payload.** `resolveErrorDetails` reads the fields of `HttpErrorDetails` only, so a detail it reads is a field of that type.
- **`includeMetadata`.** One default, `TRIPLE_DEFAULT_INCLUDE_METADATA` (`true`), and one parser, `resolveIncludeMetadata`, for `GET /triples`, the subject routes and the subject search; the search changes from `false` to `true`. The two query DTOs share one transform, `queryBoolean` (`src/validation/query-boolean.transform.ts`, new), which takes `true` and `false` in any case as before; the search's body takes a JSON boolean, as before. `null` gives the default, and the mapper refuses another value, as a second line behind the pipe.
- **`datatype`** is declared in `TripleValueResponseDto`: the absolute IRI of the datatype of a value of `dtTypedLiteral`, present on such a value only, with `includeMetadata=false` too. The response does not change.
- **`limit`.** Its descriptions say that it is the page size in triples on `GET /triples` and the subject reads, and the number of subjects on the subject search, in the request and in the response DTOs.
- **Tests.**
  - `tests/auth/openapi-security.spec.ts`: the list of operations without a success schema under #130 is gone. New: a table of the error statuses of each operation, compared with the document, and every error response with the error payload; the payload of the filter for an exception with every detail has exactly the fields of `ErrorResponseDto`, and its required fields are the five it always writes, with the details typed as `Required<HttpErrorDetails>`, so that a detail added to that type fails the typecheck until the test sets it; every reference of the document resolves; no property of a schema that a response reaches is a bare `type: object` or an array of arrays; `includeMetadata` has the default `true` wherever it is a parameter or a property; `datatype` is declared and optional.
  - `tests/openapi-document.helper.ts` (new): the schemas of the document, built from the DTOs of an e2e suite's application, and `undeclaredFields`, which lists what a response carries past its schema, nested fields included.
  - `tests/core-transaction.e2e-spec.ts`: the dry run and the commit compared whole with `toEqual`; the inserted id reads the inserted triple; a dry run of the next change to the subject returns the commit's `stateHash`, which differs from its `expectedStateHash`; a triple inserted twice has its id twice; the ids of three inserts, a stored triple between two new ones, are in the order of `insert`; the `400` of a batch that violates a shape has the report and no `index`.
  - `tests/literal-nodes.e2e-spec.ts`: a commit that deletes a triple of a literal subject that cannot be looked up by its value (a float stored as infinity) answers `200`, with a `stateHash` that the next dry run returns, in both validation modes.
  - `tests/triples-validation.e2e-spec.ts`: `GET /validation/subjects/:id/shapes?includeGraph=true`, with an `xsd:anyURI` literal and a stored shape, returns no field that the document does not declare.
  - `tests/triples-api.e2e-spec.ts`: the index of an invalid value, a literal subject, a triple in the reserved namespace and the first of two failing items, with nothing written; the subject search returns the RDF term fields without `includeMetadata`, and leaves them out with `false`; `datatype` with and without `includeMetadata`; a value of every typed value table, of each literal datatype, an IRI and a language-tagged literal, read with and without `includeMetadata`, has no field that the document does not declare.
  - `tests/triples.request-mapper.spec.ts`: the default and the parser of `includeMetadata` on the three routes.
  - Compared with `toEqual` instead of `toMatchObject`, so that a field the DTO does not declare fails: the value objects in `triples-api`, `auth`, `input-styles`, `language-tags` and `literal-nodes`; the transaction's responses; `GET /health` (`health.e2e-spec.ts`), its `503` included; the capabilities (`core-incremental.e2e-spec.ts`, with the `storedShapes` the instance reports at that moment, so that the test does not depend on the order of the file's tests) and `storedShapes` (`incremental-orchestration.e2e-spec.ts`).
- **Documents.** `docs/api/api-layer.md`: `includeMetadata` per route, `datatype`, the batch's `index`, the transaction's response, the error payload and which operation answers which status, and the OpenAPI section. The README (the batch, the search, the transaction, the document). `AGENTS.md`: the rules row on the success schema now covers the error statuses that HD answers with its payload, and names its test and how it holds the payload's details.

## Verification

- The full check: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 1,994 tests passed, 115 files; `npm run check:mutations`: 16 of 16 mutations rejected (their lines in `triple.service.ts` are unchanged).
- The document as it is published, built without a database as `tests/auth/openapi-security.spec.ts` builds it: 14 operations, each with a success schema and its error statuses, 38 schemas.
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
| `datatype` in `SubjectValidationGraphValueDto`; the items of `shapeTriples` without `ShapeTripleResponseDto` | `returns only fields that the OpenAPI document declares, for the subject graph and the shape triples` |
| `appliedShapeIds` as an array without an item type; `code` without `type: String`; `rawValue` of the subject graph without its `oneOf` | `describes every property of the schemas that responses reach: …`, each alone |
| a field more in `HttpErrorDetails`; a field that `resolveErrorDetails` reads past that type | the typecheck, in the test and in `http-error.util.ts` |
| `insertedTripleIds` reversed, sorted ascending, sorted descending | `returns the ids of the inserts in the order of insert, …` |
| the hash after the commit read with `triplesOfSubjects` directly, without the fallback to the whole dataset | `hashes a literal subject without a form its parse takes after a commit …`, in both validation modes (a `500`) |
| a field more on the values of `dtTime` | `returns only the fields that the OpenAPI document declares, for a value of every datatype, …` |

The capabilities test of `tests/core-incremental.e2e-spec.ts` failed with `--sequence.shuffle` and the seeds 7 and 1234 while it expected the `storedShapes` of an instance that knows no shapes yet; it passes with both now.

- **Own review** ("Review before a pull request is ready"): three reviewers, one each for correctness and edge cases; security, the contract and the documents; and tests and checks, and then a fourth who tried to refute each finding. No P0 or P1. Two P2s and seven P3s survived, all fixed in this pull request:
  - P2: the `503` of the database said that a write that answers it is not committed, also on the `GET` routes; a connection lost during `COMMIT` and the read after the commit of `POST /triples` and the all-or-nothing batch contradict it. The texts now say what holds, per route.
  - P2: four schemas of the validation routes did not describe what the routes return (`datatype` and `rawValue` of the subject graph, `appliedShapeIds`, `shapeTriples`, the result `code`); fixed, with a check of the document and an e2e test of the shapes route.
  - P3: the documents promised `index` for every item that fails before anything is written, also one that the `ValidationPipe` refuses.
  - P3: `limit` changed type from `number` to `integer` without a word in the note.
  - P3: the documents said that each operation lists every status it can answer, and that the test covers every field the filter writes; they now say which statuses, and the test is held to `HttpErrorDetails` by the typecheck.
  - P3: no test checked the order of `insertedTripleIds`.
  - P3: no test committed a change to a literal subject that cannot be looked up by its value.
  - P3: `docs/api/api-layer.md` said that the e2e tests compare every value object whole; five tables' values are compared with `expect.objectContaining`. A test now checks the fields of a value of every table against the document, and the sentence says so.
  - P3: the capabilities test depended on the order of its file's tests.

  One finding was refuted in part: an extra field on the values of those five tables does fail `tests/onedb-values.e2e-spec.ts`; the rest of it stands and is fixed, as above. One finding outside this diff, already on `main`: in a best-effort batch, a read that fails after an item's commit counts the item as succeeded and also lists it as failed. It is reported to the owner for an issue.

## Remarks

- **The response of `POST /triples/subjects/search` changes for a client that omits `includeMetadata`:** its values now carry `rdfTermType`, `rdfDatatype` and `rdfTerm`, as the `GET /triples` routes have always returned them. A client that sends the flag notices nothing.
- **Additive changes.** A commit of `POST /triples/transaction` returns `insertedTripleIds` and `stateHash` beside the fields it had; the error payload of a refused all-or-nothing batch gains `index`. Nothing is removed or renamed.
- **The OpenAPI document changes:** new schemas (the error payload, health, capabilities, the transaction's response, the shape triples and their terms), the error statuses of each operation, `datatype`, the default of the search's `includeMetadata`, and descriptions. The schemas of the validation routes now describe what they returned already: `appliedShapeIds` of a report is an array of strings instead of an array of arrays, `code` of a result a string, `rawValue` of the subject graph a boolean, number or string, and the items of `shapeTriples` objects instead of strings. `limit` in `TripleCollectionResponseDto` and `SubjectGraphCollectionResponseDto` changes type from `number` to `integer`: its values were always whole numbers, but it is the one type change that is not an addition, and a generated model (a double that becomes an integer) and a snapshot comparison show it. Consumers that keep a contract snapshot of it regenerate it.
- **Decisions this change took.**
  - `index` is set where one item that passes the request's schema check refuses the batch before anything is written: an invalid value or term, a literal subject or predicate, a triple in the reserved namespace. A SHACL violation judges the dataset as written; its results name focus nodes, which need not be one item's subject, so it has no `index`. The `400` of the `ValidationPipe`, which names an item's field by its path (`items.1.subject …`), has none either; the documents say so. The `500` of an unexpected error while HD maps an item keeps the item's `index`, which the documents say too: that is the smaller change.
  - The listed statuses are those HD answers with its payload: `408` and `431`, which Node answers, and a `500`, which every route can answer on a fault, are not listed.
  - `400` is listed on every protected operation, also where only an invalid `x-on-behalf-of` gives it, and `413` and `415` on the `POST` routes without a body, as Fastify answers them there.
  - The commit reads the touched subject graphs a second time, after its writes, for `stateHash`: the same reads as the hash before the writes, the whole dataset only for a literal subject that cannot be looked up by its value.
- **Found, not changed.**
  - The `400` of a transaction whose insert is refused has no `index`; the issue asks it of the batch only.
