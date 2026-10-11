# Remove Triple Metadata Writes

## Date

2026-04-18

## Summary

The generic OneDB API no longer writes internal RDF metadata triples when triples are created. The write path now stores only the main triple through `Triples`, `valueList` and the existing `dt*` tables.

## Motivation

We have tightened the architectural boundary:

- the core API guards technical storage consistency
- the core API no longer enforces substantive RDF semantics through automatically created metadata triples
- applications on top of the API may store such semantic triples themselves when needed

## Main changes

1. Write-side metadata creation has been removed from `TripleService`.
   - `createTripleInTransaction(...)` now writes only the main triple.
   - `persistTripleComponentMetadata(...)` has been removed.

2. The e2e tests have been adapted to the new contract.
   - repeated creates still check deduplication of main triples
   - new writes must now explicitly add *no* `meta:rdf-term-kind` or `meta:rdf-datatype` triples

3. The documentation has been updated.
   - the README now states explicitly that RDF semantics lie primarily with the application layer
   - the Swagger texts no longer claim that new writes automatically register metadata triples

## OneDB schema objects in use

This change stays entirely within the existing schema:

- `Triples`
- `valueList`
- `dataTypes`
- the existing `dt*` tables, including `dtString`, `dtBoolean`, `dtDateTime` and the other supported typed-value tables

No new tables or other storage structures were added.

## Functional effect

- `POST /triples` and `POST /triples/batch` now write only the triples the caller supplies
- the API no longer creates internal RDF metadata triples
- applications can still store such triples themselves through the same generic endpoints

## Verification

Run and green:

- `npm run typecheck`
- `npx vitest run tests/triples-api.e2e-spec.ts tests/onedb-triples.e2e-spec.ts`
- `npm test`

## Point of attention

The read path can still derive RDF semantics or read them from existing metadata. This commit only changes the automatic addition of metadata on writes. A next iteration can further simplify the remaining RDF-specific read/output logic if we want to carry this architectural line through completely.
