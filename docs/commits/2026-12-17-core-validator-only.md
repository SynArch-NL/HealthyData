# The core validator is the only one

## Summary

Issue [#139](https://github.com/SynArch-NL/HealthyData/issues/139). `TripleService` and `SubjectShapeValidationService` declared `CoreValidationService` optional, while the module always provides it. Behind that, about a thousand lines of `src/` could not run in production: a second validator, the write paths around it, and entry points that only tests called. They are removed. The unit tests that covered them made the service look tested; the new ones run the write path as the module wires it, with the real validator. No route changes its contract.

## Changes included

`src/`, 48 lines added and 999 removed:

- **`CoreValidationService` is required** in `TripleService` and `SubjectShapeValidationService`. The stored half of the `shapes:write` check is no longer conditional on it.
- **Removed from `src/validation/shacl`:** `ValidationService`, `ShapeDefinitionProvider` with its one implementation that returned nothing, `hasResourceClass`, both `findDefinitionsForTargetClass`, `assertDatabase`, and the methods of `SubjectShapeValidationService` that no route called. What remains of that service reads the subject's graph and takes the verdict from `explicit()` or `resolved()` under the validation lock.
- **Removed from `TripleService`:** the branches without a core validator, `createTripleFromRawValues`, the fallback for a storage service without `storeValuesInTransaction`, and the `typeof` checks of `toValueStorageInput`. The API's parsers give each datatype a value of its own JavaScript type, and the storage mapping checks the lexical form again, but not of a boolean or a string: for those two the parser is the only check, which `triples.request-mapper.spec.ts` now tests.
- **Removed from the repositories and the value services:** `TripleRepository.hasBySubject`, `findByPredicate` and `findByObject`, `OneDbValueRepository.findTypedValueIdByExactValue`, `ValueStorageService.storeValue`, and the `catch` for a unique violation on `valueList` that the upsert cannot give.
- **Removed because nothing used them any more:** `isUniqueViolation` and `extractSqlConstraint` (`sql-state.util.ts`), `TripleRawDatatypes`, `RESERVED_METADATA_NAMESPACE`, the check for double shape ids in `ShapeRepository`, and six re-exports of `triple-rdf-term.ts`.
- **No collaborator is asked whether it has a method:** the two `as Partial<…>` probes are gone.

Tests, 783 lines added and 1,985 removed:

- **`tests/onedb-triples/in-memory-onedb.helper.ts`** (new): a store in memory behind `TripleService`, with the real `CoreValidationService` and its worker. Each collaborator is typed as a part of its class, and fails a test that calls another member. A transaction that throws is undone, and a write outside the transaction that holds the validation lock fails.
- **`triple.service.spec.ts`**, rewritten on that store. The write path runs with full and with incremental validation: one triple, a batch in both modes, a transaction with its dry run, the `shapes:write` refusal on each route, the reserved namespace, and a violation that rolls back. The dry run and the commit also count how often they read and validate the whole store. The read tests stay, over stored triples instead of scripted replies.
- **`explicit-shapes.spec.ts`** (new): each constraint of the legacy JSON format through `CoreValidationService.explicit()`. It replaces `shacl-validation.service.spec.ts`, which put the same questions to the removed validator.
- **`subject-shape-validation.service.spec.ts`**, rewritten: the read before the lock, the read and the validation under it, and the `404` before it.
- **`value-storage.service.spec.ts`** goes through `storeValueInTransaction`, and loses the test of the removed `catch`. `shape-scope.spec.ts` also checks that a refused batch stores no values.
- **The database suites** called `storeValue` and `createTripleFromRawValues` to prepare data. They now use the entry points of production; their assertions are the same. `pg-client-concurrency.e2e-spec.ts` loses its second `ShapeRepository`, built with a reader without `readValues`.
- **`source-rules.spec.ts`**: the lists of optional parameters and of probes are empty, so any new one fails.

Documentation: `AGENTS.md` ("Rules", "Layers", "SHACL validation"), README ("Legacy JSON shape adapters") and `docs/architecture/core-api-boundaries.md` describe what remains.

## Verification

- `npm run typecheck`, `npm run build`, `npm run check:build` and `npm test` against a disposable PostgreSQL: 96 files and 1,402 tests before `main` was merged in, 95 files and 1,493 tests after it.
- Each exported class of `src/validation/shacl` has a caller on a route: the three legacy routes, the audit or the writes.
- Behaviour broken on purpose, one change at a time and restored afterwards. Each fails a test of the spec named:

| Spec | What was broken |
| --- | --- |
| `triple.service` | the `shapes:write` check does nothing; does not ask the stored shapes; is missing for one triple, for an all-or-nothing batch, for a transaction, or for the deletions of a transaction |
| `triple.service` | `assertWritten` is skipped, or its failure swallowed: for one triple, for an all-or-nothing batch, for a transaction |
| `triple.service` | a write counts as committed before its transaction, or a dry run does |
| `triple.service` | a commit without the hash of a dry run, or with a stale one, is accepted |
| `triple.service` | a triple sent twice goes into one statement twice; a best-effort batch stops at its first failure; a value gets another language |
| `subject-shape-validation.service` | no read before the lock; a validation that does not run under it |
| `explicit-shapes` | `sh:in` ignores the language; no check of the target class; the counts, or the class, datatype and node kind, are dropped |
| `triple.service` | a dry run reads the store again, or validates twice; a batch without `includeItems` reads its triples back; a filter on `false` is ignored |
| `triples.request-mapper` | a wrong type for a boolean, a string or an IRI is accepted |
| `explicit-shapes` | the stored `rdfs:subClassOf` triples count |

- Own review before the pull request was marked ready, in three parts. Correctness and security: no finding; both versions ran side by side against PostgreSQL in both validation modes, about 8,500 generated requests with every statement compared and about 40,000 refused and accepted inputs, without a difference. Tests and documentation: one P2 and five P3, all fixed. The P2 was the untested type check of the parser; the others were tests that proved less than the ones they replaced, or than their titles.
- `main` was merged in after #217 (a stopped validation worker) and #218 (unused scripts and SQL). One conflict, in `tests/onedb-values.e2e-spec.ts`: #218 removed the test "replaces the btree constraint of a database from before, keeping its values" together with the conversion it covers, and this branch had changed the calls in it. The test stays removed. `AGENTS.md`, `README.md`, `triple-rdf-metadata.ts` and `core-validation.service.ts` merged without a conflict; the changes of both sides were compared with the result. The type check, the build, its check and all tests ran again on the result. A review of the merge on its own found no lost code, test or text: by name, each test is there or gone as the changes of the two sides add up. It found one comment in that test file that explained itself by the removed test (P3), which is removed too. Apart from commit notes, nothing in the tree now names what either side removed.

## Remarks

- **`explicit()` is unchanged.** It reads the whole dataset for each call, and it looks at the stated `rdf:type` only: an instance of a subclass of the `targetClass` gives `TargetClassMismatch`, and one of a subclass of a `sh:class` gives `ClassMismatch`, where a stored shape takes both as instances. Changing that changes the verdicts of a route that exists for older clients, so README states it instead.
- **The `source` of a summary** in `GET /validation/subjects/:id/shapes` stays in the contract, with its fallback `code`. Every summary comes from the stored shapes, so its value is always `triples`, as it was.
- `tests/auth.e2e-spec.ts` covers the query behind `touchesStoredShapes`; the store in memory answers that question from the nodes that the validator walks as shapes.
