# The subject search bounds its patterns and objects and looks their values up together

## Summary

Issue [#118](https://github.com/SynArch-NL/HealthyData/issues/118). `POST /triples/subjects/search` builds one `EXISTS` subquery per pattern, and neither `patterns` nor `objects` had a maximum. PostgreSQL's planning time grows faster than linearly with the number of subqueries: on a store of one triple, 100 patterns answered in 0.75 s, 200 in 5.4 s, 400 (a 38 kB body) in 65 s, and 800 were still running in PostgreSQL nine minutes after the caller had gone. Before the statement, every predicate and object was looked up with its own query, all at once on the pool.

The search now takes at most `TRIPLE_SEARCH_MAX_PATTERNS` patterns (default 20, configurable up to 50) and `TRIPLE_SEARCH_MAX_OBJECTS` objects over all its patterns (default 10,000), as configuration with fixed defaults, which is how the owner decided request maxima for #151. Above them it answers `400` before any value is looked up. The values of all patterns are looked up together, one statement per value table, and patterns that resolve to the same values are searched once. The search itself keeps its per-pattern `EXISTS` statement, whose planning time the maximum now bounds.

## Changes included

- `src/validation/env.schema.ts`, `.env.example`: `TRIPLE_SEARCH_MAX_PATTERNS` (1 to 50) and `TRIPLE_SEARCH_MAX_OBJECTS` (1 to 50,000).
- `src/api/triples/triples.request-mapper.ts`, `triples.controller.ts`: the maxima, counted as sent before the terms are parsed; the OpenAPI description names them.
- `src/infrastructure/onedb-values/one-db-value.repository.ts`, `value-lookup.service.ts`: `findValueListIdsByExactValues` and `findMatchingValueListIdsOfEach`, the lookup of many values of one table in one statement with array parameters.
- `src/infrastructure/onedb-triples/triple.service.ts`: `findExpandedSubjectGraphs` looks every distinct term up once and drops patterns that resolve to the same values.
- `src/infrastructure/onedb-triples/triple.repository.ts`: a comment on why the statement has one `EXISTS` per pattern.
- Tests: `tests/onedb-triples/triple.repository.spec.ts` checks that a pattern's objects are one array parameter, also for 10,000 of them; `tests/onedb-triples/triple.service.spec.ts` that every distinct term is looked up once, that equal patterns reach the repository once and that an unknown term searches nothing; `tests/triples-api.e2e-spec.ts` searches with 20 distinct patterns and 10,000 objects, with as many statements as a search of one pattern and one object, refuses one pattern or one object more, and checks that a subject must match every pattern, also when two patterns share a predicate; it sets the maxima it expects; `tests/triples.request-mapper.spec.ts` passes the default maxima.
- README ("Generic triples") and `docs/api/api-layer.md` (paging and filters).

## Verification

- `npm run typecheck` passes; the full suite passes against a disposable PostgreSQL 16.
- Own review (correctness, security, tests and documentation, then a reviewer who tried to refute each finding). The first version replaced the per-pattern `EXISTS` statement with one join over all patterns (`GROUP BY` subject `HAVING count(DISTINCT pattern) = n`), as #118 asked. Measured on a store of 4.8 million triples where one predicate holds 3.6 million, that statement could not stop at the limit: 20 patterns on frequent pairs took 54 to 84 s and 1.5 GB of temporary files, against 0.22 to 0.45 s, planning included, for the `EXISTS` statement, and one frequent pattern 191 ms against 1 ms. With 20 patterns the `EXISTS` statement plans in 12 to 63 ms, so this change keeps it and lets the maximum bound its planning; #118's acceptance criterion that the repository test no longer pins a statement with one subquery per pattern is therefore left on purpose. The other findings, all fixed: the e2e test sent 20 patterns that merged into one and timed nothing that could fail, and hard-coded the defaults; the merging of patterns was untested; the documents read as if repeated patterns counted once toward the maximum; and a comment claimed the maxima check bounded the body's cost.
- Measured alongside: with about 50,000 values or more the bulk lookup runs in parallel, and on a PostgreSQL with Docker's default 64 MB of `/dev/shm` concurrent maximal searches then answered 500 (SQLSTATE 53100); the maximum of 10,000 objects over all patterns keeps the lookup serial.

## Remarks

- The owner confirms the default maxima in this pull request. The decision on configurable request maxima is recorded in the decision index by the pull request for #151.
- The global `ValidationPipe` validates the whole body before the maxima are checked, up to about 2 s of event-loop time for a body at the 8 MiB limit; that predates this change and belongs to #151's request bounds. A statement that keeps running after its caller has gone is not cancelled yet; that is part of #120.
