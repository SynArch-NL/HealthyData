# The subject search bounds its patterns and runs as one statement of fixed shape

## Summary

Issue [#118](https://github.com/SynArch-NL/HealthyData/issues/118). `POST /triples/subjects/search` built one `EXISTS` subquery with two parameters per pattern, and neither `patterns` nor `objects` had a maximum. PostgreSQL's planning time grew faster than linearly with the number of subqueries: on a store of one triple, 100 patterns answered in 0.75 s, 200 in 5.4 s, 400 (a 38 kB body) in 65 s, and 800 were still running in PostgreSQL nine minutes after the caller had gone. Before the statement, every predicate and object was looked up with its own query, all at once on the pool.

The search now has two maxima, `TRIPLE_SEARCH_MAX_PATTERNS` (default 20) and `TRIPLE_SEARCH_MAX_OBJECTS` per pattern (default 10,000), as configuration with fixed defaults, which is how the owner decided request maxima for #151. Above them it answers `400` before any value is looked up. The values of all patterns are looked up together, one statement per value table, and the search itself is one statement that takes the patterns as three array parameters and keeps the subjects that hit every pattern (`GROUP BY` subject, `HAVING count(DISTINCT pattern) = n`). Equal patterns count once.

## Changes included

- `src/validation/env.schema.ts`, `.env.example`: `TRIPLE_SEARCH_MAX_PATTERNS`, `TRIPLE_SEARCH_MAX_OBJECTS`.
- `src/api/triples/triples.request-mapper.ts`, `triples.controller.ts`: the maxima, checked before the terms are parsed; the OpenAPI description names them.
- `src/infrastructure/onedb-values/one-db-value.repository.ts`, `value-lookup.service.ts`: `findValueListIdsByExactValues` and `findMatchingValueListIdsOfEach`, the lookup of many values of one table in one statement with array parameters.
- `src/infrastructure/onedb-triples/triple.service.ts`: `findExpandedSubjectGraphs` looks every distinct term up once and drops equal patterns.
- `src/infrastructure/onedb-triples/triple.repository.ts`: `findSubjectIdsMatchingPatterns` as one statement of fixed shape.
- Tests: `tests/onedb-triples/triple.repository.spec.ts` checks that two and forty patterns give the same statement with six parameters (it pinned the statement with a subquery per pattern before); `tests/triples-api.e2e-spec.ts` searches with the maximum of patterns and objects, refuses one more of each, and checks that a subject must match every pattern, also with a pattern repeated; `tests/triples.request-mapper.spec.ts` passes the default maxima.
- README ("Generic triples") and `docs/api/api-layer.md` (paging and filters).

## Verification

- `npm run typecheck` passes; the full suite passes against a disposable PostgreSQL 16.
- The search with 20 patterns, one of them with 10,000 objects, answers within the test's limit of 5 s on the test database; the old statement needed 5.4 s for 200 patterns of one object each.

## Remarks

- The owner confirms the default maxima in this pull request.
- A statement that keeps running after its caller has gone is not cancelled yet; that is part of #120.
