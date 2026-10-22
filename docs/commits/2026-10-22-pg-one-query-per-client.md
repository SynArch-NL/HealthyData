# One query at a time on a transaction's PostgreSQL client

## Summary

HD logged `DeprecationWarning: Calling client.query() when the client is already executing a query is deprecated and will be removed in pg@9.0`. A transaction runs all its queries on one pooled client, and some read paths started several queries on that client at once with `Promise.all`: pg 8 queues such a query and warns (once per process, from the third overlapping query on), pg 9 will refuse it. This commit runs those queries one after the other, or as one query, and adds a test that fails on any overlap. Results and the HTTP contract are unchanged.

## Changes included

- **`ValueReadService.readValues`** (`value-read.service.ts`): the one query per typed value table ran side by side on any executor. It was the source of the warning: a full validation inside a write's or the audit's transaction reads the values of the whole dataset, and a dataset with values in three or more `dt*` tables overlapped on the client. On a transaction's executor the tables are now read one after the other; on the pool (no executor, or the `DatabaseService` itself) they still run side by side, each on its own connection, so reads outside a transaction keep their speed. The tables are at most 13, so this is never one round trip per value.
- **`CoreDatasetRepository.reader().triplesWithObjects`** (`core-dataset.ts`): the two IRI lookups (predicates and nodes) that ran side by side on the executor are one lookup now (`storedIris`, which returns each ID with its IRI), one round trip fewer for every backward step of incremental validation. An empty list of predicates or nodes returns no triples without a query, as before.
- **`ShapeRepository`** (`shape.repository.ts`, the legacy shape adapter): the `rdf:type` and `sh:NodeShape` lookups run one after the other (the second is skipped when `rdf:type` is not stored, which gave no shapes already), and the fallback for a value reader without `readValues` reads one value at a time.
- The `Promise.all` calls in `TripleService` (expansion of triples and subject-graph patterns) read through the pool, outside any transaction, so they stay; a comment says why. The `Promise.all` in `ShapeRepository.getShapeDefinitions` runs one database read next to the code-defined shapes, which use no executor.
- `DatabaseService.transaction()` documents that its executor runs one query at a time; `AGENTS.md` records the rule.
- **Tests**:
  - `tests/pg-client-concurrency.e2e-spec.ts` (new), with full and with incremental validation: single writes, all-or-nothing and best-effort batches (one refused), `POST /triples/transaction` as dry run and commit (one refused), reads of triples and subject graphs with and without metadata, the dataset audit, the subject validation routes, and `readValues`, both shape repositories and the incremental graph reader inside a transaction. The data has values in five `dt*` tables and a literal with an RDF annotation. Each test fails when a query starts on a client that still runs another one, or when pg emits the deprecation warning.
  - `tests/pg-query-overlap.helper.ts` (new): `ClientQueryMonitor` wraps `pg`'s `Client.prototype.query`, the clients of a `Pool` included, and counts the queries in flight per client. A first test in each suite proves it catches two overlapping queries of `DatabaseService.transaction()`.
  - `tests/onedb-values/value-read.service.spec.ts`: `readValues` reads the tables one at a time through a transaction's executor and side by side on the pool.

## Verification

- `npm run typecheck`, `npm run build`; `npx vitest run tests` against a disposable PostgreSQL 16 container: 43 files, 317 tests pass, `incremental-equivalence.spec.ts` included, and the run logs no `DeprecationWarning`.
- The new e2e suite fails against the code before this commit (8 of 12 tests: every write, transaction, validation and in-transaction read path; the reads through the pool and the monitor checks pass) and passes with it.
- Timing against the same container, 32,000 triples with values in five `dt*` tables plus IRIs, medians before → after: an all-or-nothing batch of 2,400 triples with full validation 2.58–2.62 s → 2.62–2.66 s, the whole dataset read inside a transaction 411–413 ms → 404–426 ms, the audit 863–882 ms → 834–901 ms: unchanged within noise, as pg already ran the queued queries one at a time. Reading the tables one after the other on the pool as well cost a page of 1,000 triples without metadata about 3 ms (13–16 → 17–18 ms) and the whole dataset read through the pool about 7 % (392–404 → 425–427 ms), so the pool keeps reading them side by side.

## Remarks

- No API change: consumers need no coordination.
- The warning appears once per process and only from the third overlapping query, so the test counts overlaps instead of waiting for it.
