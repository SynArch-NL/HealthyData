# The transaction's SQL is in the repository, and a commit reads the dataset once

## Summary

This is the last part of [#143](https://github.com/SynArch-NL/HealthyData/issues/143).

`TripleService.mutateTriples`, behind `POST /triples/transaction`, had three problems:
- it ran the only `DELETE` of HD as a string of its own;
- in full validation it read the whole dataset to find the deleted triples and the state hash, and a commit then read it a second time to validate;
- it wrote its inserts one triple at a time, five statements per new value, where a batch writes all of them with a fixed number of statements.

Now:
- the `DELETE` is `TripleRepository.deleteTriples`;
- the transaction reads only the triples it deletes and the graphs of the subjects it touches, in both validation modes, and the validation reads what its mode needs, so a full validation reads the dataset once. A commit that touches a stored literal subject that cannot be looked up by its value reads it twice, for the hash and to validate, as before;
- the inserts go through the batch's statements;
- `TripleTransactionDto` is in `triples.contracts.ts`.

`tests/source-rules.spec.ts` lists no SQL outside the repositories and adapters any more. The responses do not change, apart from the order of the checks above the dataset limit and the hash of a subject that the reader cannot find (see Remarks).

## Changes included

- **`src/infrastructure/onedb-triples/triple.repository.ts`:** `deleteTriples(ids, executor)`, with the ids as one array parameter. It is a no-op without ids.
- **`src/infrastructure/onedb-triples/triple.service.ts`:**
  - `mutateTriples` reads the deleted triples by id (`readByIds`) and the touched graphs by subject (`triplesOfSubjects`), in both modes. It falls back to the whole dataset only for a literal subject that cannot be looked up by its value, as before; a dry run in full validation then validates with that read.
  - The commit deletes through the repository and inserts through `insertTriplesInTransaction`.
  - `insertTriplesInTransaction` (new) holds what the all-or-nothing batch did: store the values with `storeValuesInTransaction`, write each distinct triple once with `insertTriples`, and give each input the id of its triple. The batch uses it too. The value cache of the per-triple path is gone with it.
- **`src/api/triples`:** `TripleTransactionDto` moves from the controller to `triples.contracts.ts`, unchanged.
- **Tests:**
  - `tests/core-transaction.e2e-spec.ts`: in full validation, a dry run and a commit each read the whole dataset once. With an extra read in the transaction, the test fails.
  - `tests/core-transaction.e2e-spec.ts`: a triple that a commit sends twice is written once.
  - `tests/literal-nodes.e2e-spec.ts`: a dry run whose hash falls back to the whole dataset reads it once in full validation.
  - `tests/onedb-triples/triple.service.spec.ts` expected two reads of the whole store for a commit in full validation, and now expects one. Its store in memory deletes through the repository's `deleteTriples`, and refuses any SQL of the service.
  - `tests/bulk-statements.e2e-spec.ts`: `deleteTriples` has the same statements for 1 and for 1,000 ids. The listed exception of `TripleService.mutateTriples` is gone.
  - `tests/source-rules.spec.ts`: no SQL outside the repositories and adapters.
- **Documents:** AGENTS.md (the rule of the SQL and where it may be, "Layers", the reads of a transaction), the README's source tree, and a row in the decision index for the place of `TripleService`.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 1,691 tests passed, 105 files.
- `npm run check:mutations`: 14 of 14 mutations rejected.
- Review: two reviewers, for correctness and concurrency, and for security and documentation, and a third agent that tried to refute each finding. No P0, P1 or P2 finding. A comparison e2e of `main` and this branch, in both modes, gave the same statuses, bodies and state hashes for every case it tried. What survived, and what this pull request does about it:
  - in full validation, the hash now misses the triples of a literal subject that the reader cannot find, as incremental validation already did: recorded in the Remarks and in `incremental-validation.md`, "Lookup"; the fix is [#258](https://github.com/SynArch-NL/HealthyData/issues/258);
  - a dry run whose hash fell back to the whole dataset read it twice: it now validates with that read, and `tests/literal-nodes.e2e-spec.ts` counts it;
  - the best-effort batch does not share the transaction's statements, the place of `TripleService` was not in the decision index, the change of order was larger than the note said, and the value cache was still there: corrected or removed;
  - the read-count test now takes its mode from the configuration, and a commit that sends a triple twice is tested.

  Refuted: that the rule of the SQL contradicted its test. It names the repositories of `src/validation/shacl` now anyway.

## Remarks

- **`TripleService` stays in `src/infrastructure`.** #143 leaves this to the owner, and asks the pull request to state the choice. It runs the database's transactions and the validator, and the rules of the layers hold with it there. Moving it to `src/application` would change no dependency that a rule checks.
- **"The lock in the repository".** #143 named it together with the `DELETE`. The lock is no SQL of `TripleService` any more: `DatabaseService.exclusiveTransaction` takes it, with the key of `validationLock`, as every validated write does.
- **The order of the checks changed for a dataset above `SHACL_MAX_DATA_TRIPLES`.** In full validation a transaction used to read the whole dataset first, so it answered `503` `ValidationResourceLimit` before any other check. Now the other checks come first, as in incremental validation:
  - a value that storage refuses, or the reserved namespace: `400`;
  - `shapes:write`: `403`;
  - a missing or duplicated triple, or a stale hash: `409`;
  - a commit without a hash: `400`.

  The validation then answers `503` when it reads the dataset. For a commit, that is after its `DELETE` and `INSERT`, which the rollback undoes; only the sequences of the ids advance. In both orders nothing is committed. A dry run above the limit answers `503` and no hash, so a commit gets that far only when the limit was lowered or SQL outside the API grew the store since.
- **A subject the reader cannot find.** The hash now reads the touched graphs by subject in full validation too, so it has the limit that it already had in incremental validation ("Lookup" in `docs/architecture/incremental-validation.md`). Some literal subjects are not found by their value:
  - a `dtDateTime` with more than three fraction digits (#140);
  - a literal in a table that does not fit its datatype, such as `"7"^^xsd:integer` in `dtTypedLiteral`.

  Their triples are left out of the hash, so in full validation a dry run no longer turns stale when another write changes them; the commit still validates the whole dataset. Only an older HD or SQL outside the API can have stored such a subject: since ADR 0009 the API writes no literal subject, and ADR 0002 gives each datatype one table. A hash that an instance gave before this change for such a subject answers `409` after it, and a new dry run gives the current one. The refuter of the review reproduced this with a concurrent deletion of a sibling triple: `409` on `main` in full validation, `200` now, as in incremental validation on `main`. [#258](https://github.com/SynArch-NL/HealthyData/issues/258) closed the gap in both modes: a transaction with a literal subject reads the whole dataset for its hash, so every triple of that subject counts ([note](2026-12-21-state-hash-literal-subjects.md)).
- **The inserts of a transaction.** They used to be written one triple at a time, in the order of the request. Now one statement writes them, in the same order, so their ids follow that order as before. A triple that occurs twice is written once, as before. The numbers of the ids can differ: the old path used one up for each triple that was stored already.
