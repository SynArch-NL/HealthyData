# Request bounds, paged subject reads and a worker heap that holds the triple limit

## Summary

The owner's decisions on [#151](https://github.com/SynArch-NL/HealthyData/issues/151) (option B, 2026-11-24; details 2026-12-18) are implemented.

Before this change, only the request body limit bounded the arrays of a write, the `offset` of `GET /triples` and the reads of one subject. Every array now has a maximum, and so do that offset and those reads. Each maximum is a setting with a fixed default, and a request above one answers `400` with the maximum before anything is read or written. A best-effort batch has a low maximum, because it validates each item on its own under the validation lock.

The subject reads are paged with `nextCursor`. That changes their contract.

The default worker heap goes from 512 to 1,024 MiB: by measurement the smaller of 1 and 2 GB that holds a full validation at the default triple limit of 250,000 with a margin. HD warns at start when the configured pair does not fit.

## Changes included

- `src/validation/env.schema.ts`, `.env.example` and the README:
  - Eight settings, with their defaults and the largest values they take:

    | Setting | Default | Largest |
    | --- | --- | --- |
    | `TRIPLE_BATCH_MAX_ITEMS` | 250,000 | 1,000,000 |
    | `TRIPLE_BATCH_BEST_EFFORT_MAX_ITEMS` | 100 | 10,000 |
    | `TRIPLE_TRANSACTION_MAX_INSERTS` | 250,000 | 1,000,000 |
    | `TRIPLE_TRANSACTION_MAX_DELETES` | 250,000 | 1,000,000 |
    | `TRIPLE_QUERY_MAX_OFFSET` | 100,000 | JavaScript's largest safe integer |
    | `TRIPLE_SUBJECT_PAGE_SIZE` | 10,000 | 100,000 |
    | `VALIDATION_SHAPE_MAX_PROPERTIES` | 1,000 | 10,000 |
    | `VALIDATION_SHAPE_MAX_IN_VALUES` | 1,000 | 100,000 |

  - `SHACL_WORKER_MAX_OLD_GENERATION_MB` defaults to 1,024.
  - `workerHeapHolds` gives the triples a heap holds with a margin, and `configurationWarnings` warns when `SHACL_MAX_DATA_TRIPLES` is above that.
- The request mappers and controllers:
  - `assertAtMost` refuses an array above its maximum. The maxima are settings, so the DTOs, which hold constants, cannot check them; the search's patterns and objects are checked the same way.
  - The batch checks its items, and a best-effort batch the lower of its two maxima.
  - The transaction checks its inserts and deletions.
  - `GET /triples` checks its offset.
  - The JSON shape of `POST /validation/subjects/:subjectValueListId` checks its properties and the `in` values of each.
- The subject reads:
  - `GET /triples/subjects/:subjectValueListId` and its predicate route take a `cursor`.
  - They return at most `TRIPLE_SUBJECT_PAGE_SIZE` triples in ascending `Triple.id`, with `limit` set to that size and `nextCursor` when more follow.
  - `TripleRepository.findBySubject` and `findBySubjectAndPredicate` read one row more than the page, and `TripleService` cuts the page and sets the cursor from it.
- The OpenAPI document: descriptions name each maximum. The two subject routes gain the `cursor` parameter and a `400` response.
- Tests:
  - `tests/request-bounds.e2e-spec.ts` (new) sends every bounded array and the offset at its maximum and one above it, through the HTTP app. It also reads both subject routes page by page.
  - `tests/request-bounds-config.spec.ts` (new) checks the defaults and the range of each setting.
  - `tests/validation/worker-heap.spec.ts` checks the new default and the warning.
  - `tests/triples.request-mapper.spec.ts` and `tests/validation.request-mapper.spec.ts` check the mappers at each maximum.
  - `tests/onedb-triples/triple.service.spec.ts` and `triple.repository.spec.ts` check the paging.
  - `tests/dto-validation-metadata.spec.ts` accepts the five arrays whose maxima are settings, which it listed under #151.
  - `tests/validation/report-contract.spec.ts` sets the heap of 512 MiB its test of long values needs, now that the default is larger.
- Documents:
  - `docs/api/api-layer.md`: the batch limits, the paging of the subject reads, the offset, and the JSON shape.
  - The README: a table of the maxima under "Generic triples", and the heap under "SHACL Core validation".
  - `AGENTS.md`: the rule on the arrays of a DTO.
  - The decision index, `docs/architecture/README.md`.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: RESULT_TESTS.
- `npm run check:mutations`: RESULT_MUTATIONS.
- The defaults were chosen from what the known consumers send today ([#241](https://github.com/SynArch-NL/HealthyData/issues/241)):
  - The largest batch and transaction write or replace a whole dataset of up to about 200,000 triples in one request, so those maxima default to 250,000, the default triple limit.
  - The largest subject read holds about 1,800 triples, against a page of 10,000.
  - No consumer sends a best-effort batch, an `offset` or a JSON shape.
- The heap was measured on synthetic data, on Node 22, with the build of this branch's base:
  - The data: 745 shape triples (14 node shapes with about 100 property shapes using `sh:datatype`, `sh:minCount`, `sh:maxCount`, `sh:class`, `sh:in`, `sh:pattern` and `sh:nodeKind`), and resources of 12 classes with about 10 triples each (strings, integers, booleans, dates, date-times, language-tagged strings and links).
  - Each run was a full validation in the default mode (`assertWritten`), in a fresh process, with data that conforms and with 5% of the resources violating a shape.
  - The largest dataset each heap validated:

    | Heap | Largest that validated | 250,000 triples |
    | --- | --- | --- |
    | 512 MiB | 149,000 | fails |
    | 1,024 MiB | 321,000 | about 8 s |
    | 1,536 MiB | 485,000 to 493,000 | about 7 s |
    | 2,048 MiB | 657,000 | about 7 s |

  - The smallest heap that held 250,000 triples was 800 to 832 MiB. Memory grows linearly, about 58 MiB plus 3.1 KiB per triple (330 triples per MiB). The violations made no difference, since the report stops at 1,000 results.
  - HD's process peaked at about 1.3 GB at 250,000 triples with the default heap.
  - The warning's rule, (heap − 64) × 265 triples, keeps a margin of 25% on that line. 1,024 MiB holds 254,400 by it, so the defaults give no warning.
- Review: REVIEW

## Remarks

- **The subject reads change their contract.** A response of `GET /triples/subjects/:subjectValueListId` or its predicate route holds at most `TRIPLE_SUBJECT_PAGE_SIZE` triples. A client that reads a subject with more must follow `nextCursor`; until it does, a larger page size keeps it whole.
- **In the default mode the triple limit bounds the whole store, not one request.** Above it every validated write answers `503` `ValidationResourceLimit`. Larger stores need incremental validation; making that the default is a separate decision.
- **A best-effort batch keeps a low maximum** until it validates once per batch.
- **The heap measurements found one failure that was not a `ValidationResourceLimit`.** At 2,048 MiB and 1,000,000 triples, two of four runs ended the whole process: V8 reported that the worker's isolate reached its heap limit. At 512 and 1,024 MiB, between 300,000 and 700,000 triples, none of twelve runs did. HD checks the triple limit before it hands data to the worker, so a pair that fits the warning keeps a validation away from that limit.
