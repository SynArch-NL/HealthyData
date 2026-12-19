# The domain is free of Nest and of the infrastructure

## Summary

This is the second part of [#143](https://github.com/SynArch-NL/HealthyData/issues/143).

`src/domain` was documented as free of Nest and of database code, and was not:
- three of its files threw `BadRequestException`;
- two imported types from `src/infrastructure`;
- `inferRdfSemanticsFromStoredValue` switched on the names of the `dt*` tables.

The model of a triple and its values lived in `src/infrastructure/onedb-triples/triple.types.ts`, and the XSD parsers in `src/api`.

Now `src/domain` gains three things, and `tests/source-rules.spec.ts` lists no exception to the rule of the domain's imports any more:
- the model of a written triple and its values (`triples/triple-values.ts`);
- the XSD parsers (`lexical/xsd-lexical-parsers.ts`);
- HD's limits on the digits of `xsd:integer` and `xsd:decimal`, which are those of PostgreSQL's `numeric`.

The domain refuses a value with `InvalidValueError`, a plain `Error`. `asHttpError` turns it into the `400` the API threw before, with the same message and payload. The responses of the API and the status in the audit line do not change.

The domain still knows the formats of the storage that its checks share: those digit limits, and the text forms of PostgreSQL's date and time types. AGENTS.md says so.

## Changes included

- **`src/domain/invalid-value.error.ts` (new):** `InvalidValueError`. `lexical/date-time.ts`, `lexical/uri.ts`, `rdf/rdf-datatype-registry.ts` and the XSD parsers throw it.
- **`src/common/errors/http-error.util.ts`:** `asHttpError(error)` turns an `InvalidValueError` into a `BadRequestException` with its message, and returns anything else as it is. Five places ask it first, because they tell the caller's errors from HD's by `HttpException`:
  - the exception filter;
  - `toHttpErrorSummary`, for the items of a batch;
  - `DatabaseService.transaction()`, which would otherwise answer it with `500`;
  - the mapper of a JSON shape's `in` values;
  - `resolveStatusCode`, the status of the audit line.
- **`src/domain/triples/triple-values.ts` (new):** the model of a triple and its values as HD writes them, from `triple.types.ts`:
  - `TRIPLE_RAW_DATATYPES` and `TripleRawDatatype`;
  - `RDF_TERM_TYPES` and `RdfTermType`;
  - `TripleStoredDatatype`, now written out instead of derived from the storage types;
  - `TripleRawValue`, `TripleValueInput` and `TripleCreateInput`.

  `triple.types.ts` keeps the types of the reads, the batches and the filters.
- **Moved:**
  - `src/api/triples/triple-rdf-lexical-parsers.ts` → `src/domain/lexical/xsd-lexical-parsers.ts`;
  - `inferRdfSemanticsFromStoredValue` → `src/infrastructure/onedb-values/stored-value-semantics.ts`;
  - `NUMERIC_MAX_INTEGER_DIGITS`, `NUMERIC_MAX_FRACTION_DIGITS` and `integerDigitCount`, from the storage mapping → `src/domain/lexical/integer-ranges.ts`, next to the ranges of the bounded integer types.
- **Tests:**
  - `tests/domain/invalid-value-error.spec.ts` (new): the domain's refusal answers the same `400` as the `BadRequestException` it replaces; a batch item takes it as the caller's error; a transaction rolls back and answers `400`, not `500`.
  - `tests/auth/audit.interceptor.spec.ts`: the audit line of a write that the domain refuses records `400`.
  - `tests/common/all-exceptions.filter.spec.ts`: the filter answers the domain's refusal with the caller's `400`, without a log line.
  - `tests/validation.request-mapper.spec.ts`: the `400` of a JSON shape's `in` value that the domain refuses names the in-value.
  - The unit tests that call a parser or the storage mapping directly expect `InvalidValueError` where the domain refuses. One test checks a mix of the API's and the domain's refusals by the `400` the caller gets.
- **Documents:**
  - AGENTS.md: the rule of the domain, and "Layers" for `src/api`, `src/infrastructure/onedb-triples` and `src/domain`;
  - the README: the source tree;
  - the standing decisions record the choice of the domain's error, and the decision index links it.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 1,685 tests passed, 105 files. The e2e suites check the messages of refused values through every route.
- `npm run check:mutations`: 14 of 14 mutations rejected.
- Review: two reviewers, for correctness and tests, and for security and documentation, and a third agent that tried to refute each finding. One P2 survived: the audit line recorded `500` for a value that the domain refuses, while the response was `400`, because `resolveStatusCode` did not ask `asHttpError`. It does now, with a test. The P3 findings and nits are fixed too:
  - the conversions in the filter and in the mapper of a shape's `in` values had no unit test;
  - the documents claimed a domain without storage, while it knows the digit limits of `numeric` and the text forms of the date and time types; listed four places that convert where there are five; and said that `DatabaseService.transaction()` answers any error but an `HttpException` with `500`;
  - the place and date of the row in the decision index, and wording.

  Each new test fails when its fix is undone.

## Merge of `main` after #255

`main` was merged into this branch after #255 (the configuration module, the first part of #143) was merged, with #254 (ADR 0012) before it. This branch was made from the first commit of #255, so the merge brings the review commit of #255 and #254 into it for the first time. One conflict: two adjacent bullets of "Layers" in `AGENTS.md`. The review of #255 adds the depth limit of JSON bodies, the log levels and `ValidationController` to the bullet of `src/common`, and this branch adds the `400` for `InvalidValueError` to the bullet of `DatabaseService`. The resolution keeps both. The code and tests of #254 use nothing that this branch moves or changes: no type, parser or exception of `src/domain`, and no stored-value semantics. Git merged the other files that both branches change without a conflict: `README.md`, `docs/architecture/README.md` and `tests/source-rules.spec.ts`. After the merge, the full check ran again: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` (1,701 tests in 106 files) and `npm run check:mutations` (14 of 14 mutations rejected). A review of the merge redid the three-way merge of the four files that both branches change and compared every other file with its side: nothing of either side was lost or doubled. A refused value still answers `400` and an error of the child process `400` or `503`, and the lists of `tests/source-rules.spec.ts` match the merged source. It corrected two sentences of this note.

## Remarks

- This builds on the first part (#255), which is merged.
- The last part of #143 follows: the `DELETE` and the lock in the repository, a commit that reads the dataset once, and `TripleTransactionDto` in a contracts file.
- [#140](https://github.com/SynArch-NL/HealthyData/issues/140) gives each datatype one definition. It will build on `triple-values.ts` and the parsers that are now in the domain.
