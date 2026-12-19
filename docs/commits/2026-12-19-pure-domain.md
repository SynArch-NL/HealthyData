# The domain is free of Nest and of the storage

## Summary

This is the second part of [#143](https://github.com/SynArch-NL/HealthyData/issues/143).

`src/domain` was documented as free of Nest and of database code, and was not:
- three of its files threw `BadRequestException`;
- two imported types from `src/infrastructure`;
- `inferRdfSemanticsFromStoredValue` switched on the names of the `dt*` tables.

The model of a triple and its values lived in `src/infrastructure/onedb-triples/triple.types.ts`, and the XSD parsers in `src/api`.

Now `src/domain` holds three things, and `tests/source-rules.spec.ts` lists no exception to the rule of the domain's imports any more:
- the model of a written triple and its values (`triples/triple-values.ts`);
- the XSD parsers (`lexical/xsd-lexical-parsers.ts`);
- the limits of the numeric types.

The domain refuses a value with `InvalidValueError`, a plain `Error`. `asHttpError` turns it into the `400` the API threw before, with the same message and payload. The responses of the API do not change.

## Changes included

- **`src/domain/invalid-value.error.ts` (new):** `InvalidValueError`. `lexical/date-time.ts`, `lexical/uri.ts`, `rdf/rdf-datatype-registry.ts` and the XSD parsers throw it.
- **`src/common/errors/http-error.util.ts`:** `asHttpError(error)` turns an `InvalidValueError` into a `BadRequestException` with its message, and returns anything else as it is. Four places ask it first, because they tell the caller's errors from HD's by `HttpException`:
  - the exception filter;
  - `toHttpErrorSummary`, for the items of a batch;
  - `DatabaseService.transaction()`, which would otherwise answer it with `500`;
  - the mapper of a JSON shape's `in` values.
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
  - The unit tests that call a parser or the storage mapping directly expect `InvalidValueError` where the domain refuses. One test checks a mix of the API's and the domain's refusals by the `400` the caller gets.
- **Documents:**
  - AGENTS.md: the rule of the domain, and "Layers" for `src/api`, `src/infrastructure/onedb-triples` and `src/domain`;
  - the README: the source tree;
  - the standing decisions record the choice of the domain's error, and the decision index links it.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 1,685 tests passed, 105 files. The e2e suites check the messages of refused values through every route.
- `npm run check:mutations`: 14 of 14 mutations rejected.
- Review: the independent review of the pull request; its outcome follows with the commit of its fixes.

## Remarks

- This builds on the first part (#255) and shows its commits until that is merged.
- The last part of #143 follows: the `DELETE` and the lock in the repository, a commit that reads the dataset once, and `TripleTransactionDto` in a contracts file.
- [#140](https://github.com/SynArch-NL/HealthyData/issues/140) gives each datatype one definition. It will build on `triple-values.ts` and the parsers that are now in the domain.
