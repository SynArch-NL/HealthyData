# Datatype checks on large literal values

## Summary

Issue [#89](https://github.com/SynArch-NL/HealthyData/issues/89). The SHACL worker checks `sh:datatype` through `rdf-validation`, under `shacl-engine`. Its `xsd:hexBinary` pattern repeats a capturing group, so from 8,388,576 hex digits (4,194,288 bytes) V8 throws "Maximum call stack size exceeded", and a valid write fails with 503 `ValidationEngineFailure`. `rdf-validation` 0.1.1, which HD uses, also refuses every `xsd:string` character above U+FFFF and accepts lone surrogates from U+D800 to U+D8FE. 0.1.2 fixes that, but its `xsd:string` pattern fails the same way from 8,388,575 code points in a string with a character above U+00FF.

The fix goes upstream first (decision on [#97](https://github.com/SynArch-NL/HealthyData/issues/97)): rdf-ext/rdf-validation#20 fixes both patterns. This commit adds the tests that show the problem. They fail until HD moves to the release that contains the fix.

## Changes included

- `tests/validation/core-validation.spec.ts`: `sh:datatype` on large values through `CoreValidationService`:
  - `xsd:hexBinary` with 16,777,216 hex digits (valid), with one digit more, and with a trailing `G` (both `DatatypeMismatch`);
  - `xsd:string` with 8,388,608 code points including `€` (valid), with a character above U+FFFF (valid), and with a lone surrogate (`DatatypeMismatch`).
- `tests/large-literal-validation.e2e-spec.ts`, under full and incremental validation, with a body limit of 24 MiB:
  - a batch with an image of 16 MiB of hex digits;
  - the dry run and the commit of a transaction that inserts one;
  - both reading the value back unchanged;
  - a large `xsd:string` where an `xsd:hexBinary` is required, refused with `DatatypeMismatch` and not with an engine failure.
- `AGENTS.md` needs no change: it says that every e2e suite that needs PostgreSQL fails when it is unreachable, which includes the new suite.

## Verification

- **Against `rdf-validation` 0.1.1** (the lockfile), on Node 22:
  - Unit: 5 of the 6 new tests fail. The three `xsd:hexBinary` cases fail with `ValidationEngineFailure` ("Maximum call stack size exceeded"); the character above U+FFFF is refused; U+D800 is accepted. The string of 8,388,608 code points passes.
  - E2E: in both modes, the batch and the transaction fail with 503 `ValidationEngineFailure`; the large-string case passes.
- **With the fix:** with `lib/term/xsd.js` of the upstream pull request (0.1.2 plus the fix) put in place by hand, `npm run typecheck` and the full suite pass against a temporary PostgreSQL 16: 55 files, 503 tests.
- **Threshold through HTTP:** the first failing value is 8,388,576 hex digits, as in the worker alone. The smallest request that carries it is 8,388,673 bytes, 65 bytes over the default `HTTP_BODY_LIMIT_BYTES` (8 MiB). With the default limit the failure is not reachable; with a higher limit it is.

## Remarks

- The `xsd:string` case of 8,388,608 code points passes with 0.1.1. It fails with 0.1.2 alone, so it guards against taking 0.1.2 without the fix.
- The e2e suite builds the app with `createHttpAdapter`, as `main.ts` does, so the body limit is HD's own and not Fastify's default.
