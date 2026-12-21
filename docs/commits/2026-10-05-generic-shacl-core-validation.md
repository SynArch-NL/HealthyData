# Generic SHACL Core validation from OneDB

## Scope

Replace the limited production validation path with a pinned RDFJS/SHACL Core
adapter. OneDB remains the only source for data and rules; no extra tables,
schema registry or Scheduler-specific code/default content.

## Changes

- `shacl-engine@1.1.2` in a bounded, reusable worker, a compiled-shape cache
  keyed by content hash, bundled snapshot reads with RDF component semantics.
- Full final-graph validation for single writes, atomic batches and every
  best-effort item; an advisory transaction lock for concurrent API mutations.
- Exact triple transaction with a separate token, optimistic subject graph hash,
  dry run, combined validation, rollback and safe annotation cleanup.
- Capabilities, full audit, adapters for the existing subject routes and
  extended reports including warnings, details and complete shape inspection.
- Syntax/unsupported-construct guards; no SPARQL, JS, AF, imports or recursive
  shapes. Timeout/worker failure/triple limit blocks without a bypass.
- Documentation and env examples for configuration, security and storage limits.
- 35 Core adapter tests plus transaction/concurrency/indirect effects and existing
  API regressions. Two domain fixtures prove independence from domain code.

## Validation

- `npm run typecheck` and `npm run build`: passed.
- `npm run test:integration`: 176 tests / 24 files passed, with the isolated
  test database `onedb_schema_test_codex` on the disposable fco-smoke PostgreSQL (5433).
- Scheduler default installation and empty installation on fco-smoke: passed.
- Full relevant Scheduler smoke suite: 19 scenarios passed, including
  730 shifts / 1,825 person and team assignments and idempotent repetition;
  within the existing 15-minute limit. Desktop/mobile waiting and error states passed.
- No lint script in this repository. Scheduler has its own lint/typechecks/build.
- `npm audit`: existing dependency advisories remain; no
  unplanned framework major upgrade. The engine uses the pinned lodash 4.18.1.

## Limits and follow-up

- No complete new RDF storage: native blank nodes/language tags, arbitrary
  literal types and original normalized lexical forms remain limited.
- The default timeouts bound worker execution; database I/O is separate
  from this engine timeout. Direct SQL writers must respect the same lock.
- The old JSON shape/summary subset remains as a compatibility adapter;
  it is not the production validation source. No full W3C certification is claimed.
- Preview migration happens after the GitHub merge through a controlled dry run and exact
  atomic replacement of Scheduler-owned shape triples, without a database reset.
