# A dry run of POST /triples/transaction validates the terms that the commit stores

## Summary

Issue [#121](https://github.com/SynArch-NL/HealthyData/issues/121). A dry run built the terms it validated from the request (`inputTriple`, `String(value.value)`), while a commit validates the terms as read back from storage. Storage changes some values later than the request mapper does: `xsd:decimal` `"1.50"` is stored as `1.5`, and `xsd:time` `"13:45:00.10"` as `13:45:00.1`. The two could therefore judge different forms:

- a dry run with `sh:pattern "[.][0-9]{2}$"` passed and its commit answered `400`;
- a count or `sh:in` judged two forms of one stored value as two values;
- a value that storage refuses, such as `{"type":"decimal","value":1e-7}`, passed the dry run.

A dry run now builds its inserted terms through the storage mapping (`resolveOneDbWriteMapping`) and the read path (`plannedReadValue`, `storedTerm`). It validates what the commit stores and reads back, refuses what storage refuses with the same `400`, and hashes the touched subjects in their stored form.

## Changes included

- `src/infrastructure/onedb-values/value-read.service.ts`: `plannedReadValue`, what reading a value back gives once it is stored, without the database. A `real` is read back as the shortest decimal that is the same 32-bit float, as PostgreSQL writes it.
- `src/validation/shacl/core-dataset.ts`: `storedTerm`, the term of a stored value, shared by `toCoreTriples` and the dry run.
- `src/infrastructure/onedb-triples/triple.service.ts`: `plannedTriple`, and `mutateTriples` builds its inserts with it.
- `tests/dry-run-stored-terms.e2e-spec.ts` (new):
  - the steps of the issue;
  - a time and a count where two forms are one stored value;
  - a value that storage refuses, answered with the commit's message;
  - for every supported datatype, the planned term equals the term read back after storing it, the subject and predicate included.
- README ("SHACL Core validation") and `docs/api/api-layer.md` (the transaction's dry run).

## Verification

- `npm run typecheck` passes, and the full suite passes against a disposable PostgreSQL 16.
- With the previous `inputTriple` in the dry run, five of the new tests fail: the three verdicts, and the planned terms of `xsd:decimal` and `xsd:time`. The request mapper already gives the other datatypes the stored form.

## Remarks

- One implementation of the lexical rules per datatype is #140; it would make `plannedReadValue` a lookup.
- A string with a lone surrogate is still planned as sent and stored with U+FFFD: #176.
