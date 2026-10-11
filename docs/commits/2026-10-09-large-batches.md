# Large batches and ID lists

## Summary

A `POST /triples/batch` with more than 21,845 triples failed with `500 Database query failed`. PostgreSQL logged `bind message has 13334 parameter formats but 0 parameters`.

Cause: storage put every row of a bulk insert into one SQL statement as its own placeholders (`VALUES ($1, $2, $3), ($4, $5, $6), …`). The PostgreSQL protocol counts the parameters of one statement in 16 bits and accepts at most 65,535. That created three limits per batch:

- `Triples`: 3 parameters per triple, so at most 21,845 triples;
- `valueList`: 2 parameters per value, so at most 32,767 new values of one datatype;
- the `dt*` tables: 1 parameter per value, so at most 65,535 new values per table.

A count above 65,535 overflows in the protocol (78,870 became 13,334), so the error says nothing about the cause. The same pattern was present in the lookups with `IN ($1, $2, …)`. For example, deleting or looking up more than 65,535 triple IDs failed.

Every list is now passed as one array parameter:

- the inserts read their rows from `unnest($1::…[], …) WITH ORDINALITY` and insert them in input order;
- the lookups use `= ANY($1::bigint[])`.

The number of parameters therefore no longer depends on the number of rows. The behavior otherwise stays the same: the same upserts, the same conflict handling, the same order of the new IDs and the same results. The change is therefore backwards compatible for all consumers.

## Changes included

- `src/infrastructure/onedb-triples/triple.repository.ts`
  - `insertTriples`: three array parameters (`subjectId`, `predicateId`, `objectId`) through `unnest … WITH ORDINALITY`;
  - `findByIds`, `findBySubjects`, the filters of `findByFilters` and the patterns of `findSubjectIdsMatchingPatterns`: `= ANY(…::bigint[])`.
- `src/infrastructure/onedb-values/one-db-value.repository.ts`
  - `insertTypedValues`: the insert reads the values from the same typed array as the existing lookup;
  - `insertValueLists`: one datatype parameter and one array of value IDs;
  - `findValueListsByIds` and `findStoredValuesByIds`: `= ANY(…::bigint[])`.
- `src/infrastructure/onedb-triples/triple-rdf-semantics.util.ts`, `src/validation/shacl/onedb-subject-graph.repository.ts` and `src/validation/shacl/shape.repository.ts`: the same conversion of `IN` lists.
- `docs/api/api-layer.md`: the number of triples per batch is limited only by the request body limit and the validation limits.
- Tests:
  - `tests/onedb-triples/triple.repository.spec.ts`, `tests/validation/onedb-subject-graph.repository.spec.ts` and `tests/validation/shape.repository.spec.ts` follow the new SQL and parameters;
  - a new unit test inserts 30,000 triples with exactly three parameters;
  - `tests/triples-api.e2e-spec.ts` uses the production adapter (`createHttpAdapter`, 8 MiB) instead of Fastify's default limit (1 MiB). With it, a new test writes 33,000 triples with their own subjects and objects in one `all-or-nothing` batch: 66,001 new IRIs and 99,000 triple columns. It then reads back the last triple.
  - `tests/onedb-triples.e2e-spec.ts`: a new test looks up 70,000 triple IDs and subject IDs.

## Verification

- `npm run typecheck` and `npm run build`.
- `npx vitest run tests` against a temporary PostgreSQL 16 (`postgres:16-alpine`, removed afterwards): 24 test files, 187 tests passed.
- The two new integration tests fail with the source code of `main` `993c2da`:
  - the batch with `500`;
  - the lookup with the parameter error.
- They pass with this change; the batch of 33,000 triples takes about 28 s.
- The trigger comes from WebArchi (iteration 4, work set 10, storage measurements). Importing a model of about 26,000 triples failed there in one `all-or-nothing` batch.

## Remarks

- The duration of a large batch is now determined by other steps, no longer by the SQL limit. An example is the check per new subject whether it already has triples (`hasBySubject`, one query per subject). That falls outside this change.
- The request body limit (`HTTP_BODY_LIMIT_BYTES`) and the validation limits (`SHACL_MAX_DATA_TRIPLES`, `SHACL_MUTATION_TIMEOUT_MS`) remain the limits on the size of one write.
