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
    | `VALIDATION_SHAPE_MAX_IN_VALUES`, over all properties of the shape | 10,000 | 50,000 |

  - `SHACL_WORKER_MAX_OLD_GENERATION_MB` defaults to 1,024.
  - `workerHeapHolds` gives the triples a heap holds with a margin, and `configurationWarnings` warns when `SHACL_MAX_DATA_TRIPLES` is above that. Its advice names a heap only up to the largest the schema takes.
- The request mappers and controllers:
  - `assertAtMost` refuses an array above its maximum. The maxima are settings, so the DTOs, which hold constants, cannot check them. The search's patterns and objects are also checked in the mapper.
  - The batch checks its items, and a best-effort batch the lower of its two maxima. As in `TripleService`, every mode but `all-or-nothing` counts as best-effort.
  - The transaction checks its inserts and deletions.
  - `GET /triples` checks its offset.
  - The JSON shape of `POST /validation/subjects/:subjectValueListId` checks its properties, and its `in` values over all properties: the worker gets the shape beside the stored data, which is all that `SHACL_MAX_DATA_TRIPLES` counts. Measured on the default heap, 10,000 values took 0.7 s, 50,000 took 3.1 s, and 100,000 ran out of the heap.
- The subject reads:
  - `GET /triples/subjects/:subjectValueListId` and its predicate route take a `cursor`.
  - They return at most `TRIPLE_SUBJECT_PAGE_SIZE` triples in ascending `Triple.id`, with `limit` set to that size and `nextCursor` when more follow.
  - `TripleRepository.findBySubject` and `findBySubjectAndPredicate` read one row more than the page, and `TripleService` cuts the page and sets the cursor from it.
- The OpenAPI document: descriptions name each maximum. The two subject routes gain the `cursor` parameter and a `400` response.
- Tests:
  - `tests/request-bounds.e2e-spec.ts` (new) sends every bounded array and the offset at its maximum and one above it, through the HTTP app. It reads both subject routes page by page: a first, a middle and a last page, and a subject of exactly one page, which has no `nextCursor`.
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
- `npm test` against a disposable PostgreSQL 16: 1,680 tests in 103 files pass.
- `npm run check:mutations`: 14 of 14 mutations rejected. Changing `>` to `>=` in the paging of `TripleService` by hand fails the service test and the e2e test of the paging.
- The defaults were chosen from what the known consumers send today ([#241](https://github.com/SynArch-NL/HealthyData/issues/241)):
  - The largest batch and transaction write or replace a whole dataset of up to about 200,000 triples in one request, so those maxima default to 250,000, the default triple limit.
  - The largest subject read holds about 1,800 triples, against a page of 10,000.
  - No consumer sends a best-effort batch or a JSON shape. One consumer's tool that fingerprints the whole store paged `GET /triples` by `offset`, which stops at 100,000 by default; it pages by cursor before this change reaches it. Deeper pages are read by cursor, which costs the same for every page.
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
- Review before ready: three reviewers, one for each lens (correctness and edge cases, security and robustness, tests and documentation), then a fourth who tried to refute each finding with code, calculations and measurements. Nothing was refuted. Fixed here:
  - P3 (raised from P2): a JSON shape had a maximum of `in` values per property only, so 1,000,000 values could reach the worker under the validation lock. The maximum now counts the values of all properties, with a default of 10,000.
  - P3: the paging was not tested with a subject of exactly one page, nor with a middle page.
  - P3: the README said that every setting of its table refuses with `400`; the page size refuses nothing.
  - P3: `AGENTS.md` named one test file for the arrays that settings bound; the search's are tested in another.
  - Documentation: the pages of the subject reads are no snapshot; the `limit` of their response changes meaning; the larger heap needs memory; and a remark said that a pair that fits the warning keeps every validation within the heap, which explicit shapes and long values do not.
  - Nits: a best-effort batch is bounded for every mode but `all-or-nothing`, as the service decides; the advice of the heap warning names no heap above the largest the schema takes; the doc comment of `configurationWarnings` is back in place; two wordings, in this note and in a test.
- Stays: an offset above JavaScript's largest safe integer is refused by the DTO, with that bound in its message instead of `TRIPLE_QUERY_MAX_OFFSET`. It is still a `400` with a true bound. Inserts above `SHACL_MAX_DATA_TRIPLES` fail only after they are written, and roll back; with the defaults, the maxima equal that limit.
- Issues for what the review found outside this change or before it:
  - [#248](https://github.com/SynArch-NL/HealthyData/issues/248): a worker that reaches its heap limit can end HD's process.
  - [#249](https://github.com/SynArch-NL/HealthyData/issues/249): the IRIs of the JSON shape have no maximum length.
  - [#250](https://github.com/SynArch-NL/HealthyData/issues/250): an index for the paged subject reads, for the owner to decide.
  - [#251](https://github.com/SynArch-NL/HealthyData/issues/251): the arrays are counted only after the `ValidationPipe` has validated their items.
  - [#252](https://github.com/SynArch-NL/HealthyData/issues/252): a best-effort batch goes on when its client goes away.

## Remarks

- **The subject reads change their contract.** A response of `GET /triples/subjects/:subjectValueListId` or its predicate route holds at most `TRIPLE_SUBJECT_PAGE_SIZE` triples, and its `limit` is that page size, no longer the number of items. A client that reads a subject with more must follow `nextCursor`; until it does, a larger page size keeps it whole. The pages are no snapshot. Each page reads all triples of the subject and sorts them, because `Triples` has no index on `(subjectId, id)`; whether it gets one is [#250](https://github.com/SynArch-NL/HealthyData/issues/250).
- **In the default mode the triple limit bounds the whole store, not one request.** Above it every validated write answers `503` `ValidationResourceLimit`. Larger stores need incremental validation; making that the default is a separate decision.
- **A best-effort batch keeps a low maximum** until it validates once per batch.
- **The heap measurements found one failure that was not a `ValidationResourceLimit`.** At 2,048 MiB and 1,000,000 triples, two of four runs ended the whole process: V8 reported that the worker's isolate reached its heap limit. At 512 and 1,024 MiB, between 300,000 and 700,000 triples, none of twelve runs did. A pair that fits the warning keeps the stored data within the heap. An explicit JSON shape and long values do not count against the triple limit, though: a shape of 466,000 `in` values at 2,048 MiB ended the process in one of six runs. [#248](https://github.com/SynArch-NL/HealthyData/issues/248) makes such a validation answer `503`.
- **The default heap doubles.** At 250,000 triples HD's process peaked at about 1.3 GB. A deployment whose memory limit was sized for the old default plans about 1.5 GB, or keeps 512 MiB with `SHACL_MAX_DATA_TRIPLES` at most 118,720, which the warning names.
