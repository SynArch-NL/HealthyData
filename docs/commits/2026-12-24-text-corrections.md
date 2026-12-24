# Corrections in three texts

## Summary

Three texts said less or more than they should. No behaviour changes.

## Changes included

- **`docs/architecture/incremental-validation.md`** ([#243](https://github.com/SynArch-NL/HealthyData/issues/243)): the section "Measured" no longer names the consumer whose models were measured. The other two documents of the issue were already done: `docs/operations/pki.md` has a neutral client id since 2026-12-20, and the old commit summary is among the commit notes since #148, which keep the text of their time.
- **`sql/OneDB Postgres.sql`** ([#71](https://github.com/SynArch-NL/HealthyData/issues/71)): the header names the lookup tables `literalDatatypes` and `languageTags` among the persistent tables. Only a comment changes.
- **The OpenAPI document** ([#325](https://github.com/SynArch-NL/HealthyData/issues/325)): the description of `storedShapes.validation` in `GET /validation/capabilities` says when a write is still validated in full under `incremental`, as `docs/api/api-layer.md` does.

## Verification

- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL 16: TESTS.
- A search for the names of the known consumers finds none outside `docs/commits/`.
- OPENAPI

## Remarks

- REVIEW
