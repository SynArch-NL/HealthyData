# Biome lints the code for unused code (#153)

## Summary

Biome, which already formats the TypeScript and JavaScript, now lints them too, with four rules for unused code: no unused imports, variables, private class members or function parameters. CI fails on a finding (`npm run check:lint`). The ten imports and two variables that refactorings had left behind are removed. This is the second of the two pull requests of #153; the decision is in the decision index, with why each rule is on and why the layer boundaries stay with `tests/source-rules.spec.ts`.

## Changes included

Configuration:

- `biome.json`: the linter is on, without Biome's recommended set (`"preset": "none"`), with `noUnusedImports`, `noUnusedVariables`, `noUnusedPrivateClassMembers` and `noUnusedFunctionParameters` as errors. The parser option for the parameter decorators of NestJS stays set; `assist`, and with it the sorting of imports, stays off.
- `npm run check:lint` runs `biome lint --error-on-warnings .` over the files the formatter sees, `src/`, `scripts/` and `tests/` among them. `npm run format` stays the formatter's command and applies no lint fixes: Biome's fixes for these rules are unsafe ones, such as removing an import or giving a variable a `_`, and a finding may be a parameter that should have been used.
- CI runs `npm run check:lint` right after `npm run check:format`, in the same job.

The rules against NestJS:

- `noUnusedImports` counts a use as a type as a use, and does not turn an import into `import type`: the class of a DTO parameter stays imported as a value, which its decorator metadata needs.
- `noUnusedPrivateClassMembers` reports a constructor parameter property (`private readonly`) that nothing reads. A NestJS parameter that only injects is then written as a plain parameter that starts with `_`, which Nest still injects by its `@Inject` token; the code has none today. The rule also reports a private member that only carries decorators: the four of `TripleQueryDto` that carry the validators of two fields of the query (`IsOptionalFieldPairComplete` and `AreFieldsMutuallyExclusive`), which class-validator runs through their decorators. One range suppression (`biome-ignore-start` and `biome-ignore-end`) with its reason covers those four, and a comment above it says why.
- `noUnusedFunctionParameters` and `noUnusedVariables` ignore a name that starts with `_`, which the code already uses for a parameter before a used one, such as `(_, index)`.

The code:

- Unused imports: `IsNotEmpty` in `src/api/triples/triples.contracts.ts`, `Max` in `src/api/validation/validation.contracts.ts`, and in the tests `OneDbSubjectGraphRepository` (`tests/bulk-statements.e2e-spec.ts`), `iri` (`tests/core-incremental-limit.e2e-spec.ts`, `tests/core-incremental.e2e-spec.ts`, `tests/core-transaction.e2e-spec.ts`), `BadRequestException` (`tests/domain/lexical/value-lexical.spec.ts`), `Logger` (`tests/tls/mtls.spec.ts`), and `focusSubgraph` and `plannedReader` (`tests/validation/incremental-equivalence.spec.ts`). Each was left by a change that replaced what it was for, such as the tests of incremental validation that now run through `CoreValidationService`.
- Unused variables: the constant `XSD` of `tests/validation-verdicts.e2e-spec.ts`, whose tests name the datatypes by their prefixed names, and `admin` of `tests/db/statement-reply-limit.e2e-spec.ts`, a `DatabaseService` that the suite created and no test used: the tests see that the ended connection freed the validation lock through the next write.

Documents: AGENTS.md (the command, a rule with its check, the paragraph after the commands, and `npm run check:lint` in the full check after merging `main`), the README ("Continuous integration"), CONTRIBUTING.md ("Code style") and a row in the decision index.

## Verification

- `npm run check:lint` passes. Before the removals it reported 15 findings: 9 of `noUnusedImports` (10 imports), 2 of `noUnusedVariables` and 4 of `noUnusedPrivateClassMembers`, the members that carry validators; `noUnusedFunctionParameters` found none.
- The check fails where it should, on samples that were removed again: an unused import in `src/` and in `tests/`, an unused variable in `src/` and in `scripts/`, an unused parameter before a used one, and an unused private member right after the suppressed range. It passes a parameter that starts with `_`, also before a used one in a callback.
- The full check: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: 2,037 tests passed, 117 files; `npm run check:mutations`: 16 of 16 mutations rejected.
- The independent review follows on the pull request.

## Remarks

- Biome's recommended set stays off. On this code it reports nearly 2,000 findings, almost all of style (`useTemplate`, `noNonNullAssertion`, `useImportType`); the few of its correctness and suspicious rules are no defects, such as a number literal beyond the precision of a double that a test uses on purpose.
- The rules that Biome lacks, and the layer boundaries, are checked by `tests/source-rules.spec.ts`, as before.
- Own review on the pull request: one reviewer for correctness, security, and tests and documents, who also tried to refute each finding. Three P3s:
  - the decision row said that `noUnusedPrivateClassMembers` found none, without the suppression of the four members of `TripleQueryDto`; it now names it;
  - a suppression that suppresses nothing only warned, so a stale one would stay; `check:lint` now runs with `--error-on-warnings`, and a stale suppression fails it;
  - the rule row of AGENTS.md does not name the suppression: it stays, as the members carry validators and the suppression explains itself in the code.
