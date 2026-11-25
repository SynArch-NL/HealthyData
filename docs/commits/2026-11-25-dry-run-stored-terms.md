# A dry run of POST /triples/transaction validates the terms that the commit stores

## Summary

Issue [#121](https://github.com/SynArch-NL/HealthyData/issues/121). A dry run built the terms it validated from the request (`inputTriple`, `String(value.value)`), while a commit validates the terms as read back from storage. Storage changes some values later than the request mapper does: `xsd:decimal` `"1.50"` is stored as `1.5`, and `xsd:time` `"13:45:00.10"` as `13:45:00.1`. The two could therefore judge different forms:

- a dry run with `sh:pattern "[.][0-9]{2}$"` passed and its commit answered `400`;
- a count or `sh:in` judged two forms of one stored value as two values;
- a value that storage refuses, such as `{"type":"decimal","value":1e-7}`, passed the dry run.

A dry run now builds its inserted terms through the storage mapping (`resolveOneDbWriteMapping`) and the read path (`plannedReadValue`, `storedTerm`). It validates what the commit stores and reads back, refuses what the storage mapping refuses with the same `400`, and hashes the touched subjects in their stored form. A float is read back as PostgreSQL writes it: only the database knows that form exactly, so the dry run asks it in one query for all its floats.

## Changes included

- `src/infrastructure/onedb-values/value-read.service.ts`: `plannedReadValue`, what reading a value back gives once it is stored, and `plannedReadValues`, which asks the database for the read-back of every float.
- `src/infrastructure/onedb-values/one-db-value.repository.ts`: `readBackReals`, one `unnest($1::real[])` on the transaction's executor.
- `src/validation/shacl/core-dataset.ts`: `storedTerm`, the term of a stored value, shared by `toCoreTriples` and the dry run.
- `src/infrastructure/onedb-triples/triple.service.ts`: `planInserts`, with which `mutateTriples` builds its inserts.
- `tests/dry-run-stored-terms.e2e-spec.ts` (new):
  - The verdicts: the steps of the issue; a time and a count where two forms are one stored value; a float that PostgreSQL writes in another form, against `sh:in`.
  - A value that the storage mapping refuses, answered by the dry run, the commit and a single write with the same status and message.
  - A literal subject hashed as stored, so a dry run that has gone stale answers `409`.
  - The planned term equals the term read back after storing it, for every supported datatype in the term style. This includes floats that PostgreSQL writes in another form (ties, a boundary, a power of two), the legacy and structured styles, and a literal subject and predicate.
- `tests/onedb-triples/triple.service.spec.ts`, `tests/auth/shape-scope.spec.ts`: their doubles of the value read service plan values without a database.
- README ("SHACL Core validation") and `docs/api/api-layer.md` (the transaction's dry run).

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16.
- With `inputTriple` in `mutateTriples` instead, the verdict tests fail. Without the database's read-back of floats, the nine float tests fail.
- Own review: two reviewers (correctness and security; tests and documentation), then a reviewer who tried to refute every finding. These stood and are fixed:
  - **The first version planned a float with a JavaScript rule for its shortest form.** About 0.5% of float32 values came out unlike PostgreSQL's text, so a dry run judged them differently from the commit, where `main` had agreed. It now asks the database, which gives exactly what is read back at every `extra_float_digits`.
  - **The tests used one input style and floats already in stored form.** Two mutants survived the full suite: "plan the object only" and "hash over the request's subjects".
  - **The refusal test did not assert the commit's status.**
  - **The documents promised that every value storage refuses is refused by the dry run.** Only the storage mapping's refusals are shared; a number beyond PostgreSQL's limits is [#178](https://github.com/SynArch-NL/HealthyData/issues/178).
  - **This note overstated** what the request mapper already does for floats.

## Remarks

- One implementation of the lexical rules per datatype is #140; it would make `plannedReadValue` a lookup.
- A string with a lone surrogate is planned as node-postgres sends it to PostgreSQL, with U+FFFD in its place, so the dry run judges and hashes what is stored (from Codex's review). Refusing such strings altogether is #176.
