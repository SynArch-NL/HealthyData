# Tests prove what their titles say, alone and in any order

## Summary

Issue [#136](https://github.com/SynArch-NL/HealthyData/issues/136). Some tests could not fail when the behaviour in their title broke: they looked in a table that no longer holds the value, accepted any number above zero, or only expected a script to finish. Others passed only after the test before them, or waited a fixed time. These tests now check the behaviour itself, and each prepares the state it needs. Only tests, this note and one sentence of `AGENTS.md` change.

## Changes included

Assertions, in the order of the issue:

1. **No annotation triples** (`triples-api.e2e-spec.ts`, `onedb-triples.e2e-spec.ts`). Both looked for the annotation predicates in `dtString`, while IRIs are in `dtIri`. They now expect the created triple to be the only one in the store, in whatever table an annotation would be.
2. **`dtDateTime` and `dtDate` as the driver returns them** (`value-read.service.spec.ts`). Already solved: `DatabaseService` has node-postgres read both types as text, and the spec covers that text and the refusal of a `Date`. One mock held a fraction that PostgreSQL does not write (`13:45:00.000`); it is now `13:45:00`.
3. **The unique violation in `value-storage.service.spec.ts`.** Left alone: it tests the `catch` of `insertValueListOrReuseExisting`, which production cannot reach and which #139 removes together with its test.
4. **Upsert of a triple** (`triple.repository.spec.ts`). "reuses an existing triple id through ON CONFLICT upsert semantics" is removed: it expected the id its own mock returned. "reuses existing RDF-terms and the existing triple on repeated POST /triples without adding metadata triples" in `triples-api.e2e-spec.ts` proves it against the database.
5. **Rollback of an all-or-nothing batch.** The test in `triples-api.e2e-spec.ts` sends a malformed item, which is refused before any transaction, so it is now called "writes nothing of an all-or-nothing /triples/batch with a malformed item". The rollback is proved in `core-transaction.e2e-spec.ts`, "rejects invalid candidates and rolls back all-or-nothing writes". That test checked only that the store was still valid, which it also is with part of the batch in it; it now counts the triples as well.
6. **Seed fixtures** (`seed-fixtures.e2e-spec.ts`). The exact numbers of triples and values instead of "more than zero", and `dtIri` in the checks for duplicates and for references without a value.
7. **The deduplication script** (`schema-term-kind-split.e2e-spec.ts`). The test now creates duplicate values, references and triples in a database without the constraints. It checks that the lowest ids stay, that the references and triples point to them, and that the schema can be applied afterwards. The bootstrap (`onedb-test-db.ts`) now empties the three tables that this test fills before it applies the schema, because a run that stopped halfway would leave duplicates that the schema refuses.
8. **The reader double of `incremental-equivalence.spec.ts`.** Already solved: it matches nodes by term kind and value (`termKey`), like the SQL reader. Nothing changed.

Order, state and timing:

- **`onedb-values.e2e-spec.ts`** empties the tables before each test with `TRUNCATE`, which leaves no dead rows for the btree index of "replaces the btree constraint…". The row-by-row cleanup is gone.
- **`seed-fixtures.e2e-spec.ts`** applies the fixtures in `beforeAll`, so the second test has data without the first.
- **`onedb-roles.e2e-spec.ts`** needs no change: the bootstrap of every suite now creates the two roles and hands the database to `onedb_owner`, so it leaves nothing behind that the others do not expect.
- **`tls-context.spec.ts`**: each test that reads the served certificate installs it first, and the two sleeps of 1.2 s wait for the logged error instead. A `reload()` on the same broken files then shows that the error is logged once.
- **`schema-term-kind-split.e2e-spec.ts`, `onedb-schema.e2e-spec.ts`, `triples-api.e2e-spec.ts`, `onedb-triples.e2e-spec.ts` and `triples-validation.e2e-spec.ts`** empty the tables before each test instead of after it or once.

Leftovers removed:

- the `suiteReady` and `oneDbSuiteReady` flags, in seven files, and the four early `return`s that let a test pass without running;
- `createdTripleIds` and `createdValueListIds`, which were filled and never read, or served only the cleanup above;
- IRIs in `dtString` in the fixture of `shape-resolution.service.spec.ts`, and the `https` spelling of `rdf:type` in `triples-api.e2e-spec.ts`;
- comments that said IRIs share `dtString`, that the suites run inside the Docker stack, and that the Docker init applies the schema again.

`AGENTS.md`, "Tests and the database", said that some suites empty the tables after each test; none does now, and one does after the file.

## Verification

Each behaviour was broken on purpose, one change at a time and restored afterwards, against a newly created database. "Before" is the test as it was, where that was run.

| Item | What was broken | Test that fails now | Before |
| --- | --- | --- | --- |
| 1 | a created triple also gets an annotation triple | `triples-api`, "reuses existing RDF-terms…" | passed |
| 1 | the same | `onedb-triples`, "reuses existing RDF-term records…" | passed |
| 2 | a stored timestamp is returned unconverted | `value-read.service`, "normalizes dtDateTime values…" and the three timestamp texts | |
| 2 | a `Date` is accepted | `value-read.service`, "refuses a dtDateTime or dtDate value that is not text…" | |
| 3 | no lookup after the unique violation | `value-storage.service`, "…falls back to lookup…" (unchanged) | |
| 4 | a triple is inserted without `ON CONFLICT` | `triples-api`, "reuses existing RDF-terms…" | |
| 5 | `COMMIT` instead of `ROLLBACK` | `core-transaction`, "…rolls back all-or-nothing writes" | failed |
| 5 | the part of the write that conforms is committed | the same | passed |
| 5 | the well-formed items are written before the refusal | `triples-api`, "writes nothing of an all-or-nothing…" | failed |
| 6 | a triple fixture looks up an IRI that is not there | `seed-fixtures`, "stores every value and triple…" | passed |
| 6 | the triple fixture has no `ON CONFLICT` | the same | |
| 6 | an IRI reference points to no value | `seed-fixtures`, "keeps every seeded value stored once" | |
| 6 | an IRI is stored twice | the same | |
| 7 | the script does nothing | `schema-term-kind-split`, "repairs duplicates…" | passed |
| 7 | the highest id stays instead of the lowest | the same | passed |
| 7 | references keep pointing to a removed value | the same | passed |
| 7 | objects of triples are not moved | the same | passed |
| 7 | duplicate triples stay | the same | passed |
| 7 | the script needs `dtIri` | the same | failed |
| TLS | broken files are judged again | `tls-context`, "…logs it once" | failed |
| TLS | a broken file drops the served certificate | the same | |
| TLS | a new certificate is not applied | `tls-context`, "serves a replaced certificate…" | |
| Schema | the value types are always set again | `onedb-schema`, "leaves the dt tables…" | |
| Schema | a value type is never converted | `onedb-schema`, "still converts…" | |
| Fixture | every shape applies to every subject | `shape-resolution.service`, "finds definitions…" | |

- Item 8: with the double matching by value again, all 62 tests of `incremental-equivalence.spec.ts` still pass. It then reads more triples than the SQL reader, which does not change a verdict.
- Dead rows: with another session holding a snapshot open, "replaces the btree constraint…" failed before ("index row requires 100016 bytes") and passes now.
- Alone: each of the 95 test files passes by itself on a newly created database, and every test passes when its title is selected with `-t`. Tests with the same title, such as those that run in both validation modes, were selected together.
- Order: the whole suite passes with files and tests shuffled, for two seeds. With tests shuffled before this change, `tls-context.spec.ts` failed.
- `npm run typecheck`, `npm run build` and `npm run check:build` pass. `npm test` passes: 95 files, 1355 tests, one fewer than before (item 4).

## Remarks

- Left for #139, because production cannot reach what they test: the unique-violation test of item 3, and `shacl-validation.service.spec.ts` and `subject-shape-validation.service.spec.ts`, whose fixtures still have IRIs in `dtString`.
- `seed-fixtures.e2e-spec.ts` names the number of rows per table, so a change of the fixtures changes those numbers too.
- Own review (one reviewer per lens: correctness and reliability, security, tests and documentation; then an attempt to refute each finding): one P2 and two P3 stood, and are fixed.
  - A run that was killed halfway the deduplication test left a test database that no later file could start on. Killed at the same point, the next files and the test itself now pass.
  - The sentence in `AGENTS.md` left out the suite that also empties the tables after the file, and a comment in `onedb-values.e2e-spec.ts` described the old cleanup.
