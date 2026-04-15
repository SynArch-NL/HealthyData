# OneDB Deduplication And Maintenance Script Split

## Samenvatting

Deze wijzigingsset minimaliseert opslag van RDF-termen en triples binnen het bestaande OneDB PostgreSQL-schema en splitst onderhoudslogica los van de basisschemadefinitie.

De write-path hergebruikt nu bestaande waarden uit `valueList` en de relevante `dt*`-tabellen, unieke constraints voorkomen nieuwe dubbelen, en race conditions vallen gecontroleerd terug op lookup. Tegelijk is het opschonen van historisch ontstane dubbelen verplaatst naar een apart onderhoudsscript, zodat `sql/OneDB Postgres.sql` alleen schema-opbouw, constraints en indexen bevat.

## Opgenomen wijzigingen

- `sql/OneDB Postgres.sql`
  - unieke constraints toegevoegd voor relevante `dt*`-tabellen, `valueList("dataTypeId", "valueId")` en `Triples("subjectId", "predicateId", "objectId")`
  - deduplicatie van bestaande data verwijderd uit het basisschema
- `sql/OneDB Deduplicate Existing Values.sql`
  - nieuw onderhoudsscript toegevoegd om eerder ontstane dubbelen in `dt*`, `valueList` en `Triples` te canoniseren en op te ruimen
- `src/infrastructure/onedb-values/`
  - lookup-first opslagpad toegevoegd voor hergebruik van bestaande RDF-termen
  - insert-logica uitgebreid met conflictbestendige fallback bij unieke constraints
- `src/infrastructure/onedb-triples/triple.repository.ts`
  - triple-opslag gebruikt nu conflictbestendige upsert-semantiek om dubbele triples te voorkomen
- `src/infrastructure/db/`
  - SQLSTATE- en constraint-informatie blijft beschikbaar voor gerichte foutafhandeling
- `tests/`
  - unit- en e2e-tests uitgebreid voor hergebruik van bestaande waarden en triples
- `README.md`
  - documentatie toegevoegd over deduplicatiegaranties en de scheiding tussen schema en onderhoudsscripts

## Gebruikte schema-objecten

- `Triples`
- `valueList`
- `dataTypes`
- `dtTinyInt`
- `dtSmallInt`
- `dtInt`
- `dtBigInt`
- `dtNumeric`
- `dtFloat`
- `dtReal`
- `dtDate`
- `dtDateTime`
- `dtDateTime2`
- `dtChar`
- `dtVarChar`
- `dtNChar`
- `dtNVarChar`
- `dtNVarCharMax`
- `dtBit`
- `dtBinary`
- `dtVarBinary`

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Opmerkingen

- Persistente opslag blijft strikt beperkt tot het bestaande OneDB-opslagmodel.
- Voor bestaande databases met historische dubbelen moet eerst het onderhoudsscript worden uitgevoerd en daarna pas de schema-update met unieke constraints.
- De kern-API blijft semantisch neutraal; de opslagoptimalisatie introduceert geen domeinspecifieke routes of extra opslagstructuren.
