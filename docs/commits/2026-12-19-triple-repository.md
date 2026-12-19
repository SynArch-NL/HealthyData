# The transaction's SQL is in the repository, and a commit reads the dataset once

## Summary

This is the last part of [#143](https://github.com/SynArch-NL/HealthyData/issues/143).

`TripleService.mutateTriples`, behind `POST /triples/transaction`, had three problems:
- it ran the only `DELETE` of HD as a string of its own;
- in full validation it read the whole dataset to find the deleted triples and the state hash, and a commit then read it a second time to validate;
- it wrote its inserts one triple at a time, five statements per new value, where a batch writes all of them with a fixed number of statements.

Now:
- the `DELETE` is `TripleRepository.deleteTriples`;
- the transaction reads only the triples it deletes and the graphs of the subjects it touches, in both validation modes, and the validation reads what its mode needs, so a full validation reads the dataset once;
- the inserts go through the batch's statements;
- `TripleTransactionDto` is in `triples.contracts.ts`.

`tests/source-rules.spec.ts` lists no SQL outside the repositories and adapters any more. The responses do not change.

## Changes included

- **`src/infrastructure/onedb-triples/triple.repository.ts`:** `deleteTriples(ids, executor)`, with the ids as one array parameter. It is a no-op without ids.
- **`src/infrastructure/onedb-triples/triple.service.ts`:**
  - `mutateTriples` reads the deleted triples by id (`readByIds`) and the touched graphs by subject (`triplesOfSubjects`), in both modes. It falls back to the whole dataset only for a literal subject that cannot be looked up by its value, as before.
  - The commit deletes through the repository and inserts through `insertTriplesInTransaction`.
  - `insertTriplesInTransaction` (new) holds what the all-or-nothing batch did: store the values with `storeValuesInTransaction`, write each distinct triple once with `insertTriples`, and give each input the id of its triple. The batch uses it too. The value cache of the per-triple path is gone with it.
- **`src/validation/shacl/core-validation.service.ts`:** `validatePlanned` no longer takes a dataset that its caller read. In full validation it reads the dataset itself.
- **`src/api/triples`:** `TripleTransactionDto` moves from the controller to `triples.contracts.ts`, unchanged.
- **Tests:**
  - `tests/core-transaction.e2e-spec.ts`: in full validation, a dry run and a commit each read the whole dataset once. With an extra read in the transaction, the test fails.
  - `tests/onedb-triples/triple.service.spec.ts` expected two reads of the whole store for a commit in full validation, and now expects one. Its store in memory deletes through the repository's `deleteTriples`, and refuses any SQL of the service.
  - `tests/bulk-statements.e2e-spec.ts`: `deleteTriples` has the same statements for 1 and for 1,000 ids. The listed exception of `TripleService.mutateTriples` is gone.
  - `tests/source-rules.spec.ts`: no SQL outside the repositories and adapters.
- **Documents:** AGENTS.md (the rule of the SQL, "Layers", the reads of a transaction) and the README's source tree.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 1,690 tests passed, 105 files.
- `npm run check:mutations`: 14 of 14 mutations rejected.
- Review: pending.

## Remarks

- **`TripleService` stays in `src/infrastructure`.** #143 leaves this to the owner, and asks the pull request to state the choice. It runs the database's transactions and the validator, and the rules of the layers hold with it there. Moving it to `src/application` would change no dependency that a rule checks.
- **"The lock in the repository".** #143 named it together with the `DELETE`. The lock is no SQL of `TripleService` any more: `DatabaseService.exclusiveTransaction` takes it, with the key of `validationLock`, as every validated write does.
- **The order of two checks changed.** In full validation a transaction used to read the dataset first. It answered `503` `ValidationResourceLimit` for a dataset above `SHACL_MAX_DATA_TRIPLES` before it looked at the deleted triples or the state hash. Now a missing triple or a stale hash answers `409` first, and the validation answers `503` when it reads the dataset, as in incremental validation. In both orders nothing is written.
- **The inserts of a transaction.** They used to be written one triple at a time, in the order of the request. Now one statement writes them, in the same order, so their ids follow that order as before. A triple that occurs twice is written once, as before.
