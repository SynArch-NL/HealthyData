# OneDB PostgreSQL DateTime2 Removal

## Samenvatting

Deze wijzigingsset verwijdert `dtDateTime2` uit de PostgreSQL-variant van het OneDB-schema.

De oorspronkelijke T-SQL-port hield zowel `datetime` als `datetime2` aan, maar in deze PostgreSQL-implementatie kwamen beide uit op `timestamp without time zone`. Daardoor was `dtDateTime2` functioneel dubbel naast `dtDateTime`. De backend gebruikt voortaan alleen `dtDateTime` als actieve datetime-opslag.

## Opgenomen wijzigingen

- `sql/OneDB Postgres.sql`
  - `dtDateTime2` tabeldefinitie verwijderd
  - `dataTypes` seed voor `dtDateTime2` verwijderd
  - unieke-constraint loop opgeschoond zodat `dtDateTime2` niet meer als actief schema-object wordt behandeld
  - type-commentaar aangepast van `datetime/datetime2` naar alleen `datetime`
- `sql/OneDB Deduplicate Existing Values.sql`
  - `dtDateTime2` verwijderd uit de onderhoudslijst met actieve `dt*`-tabellen
  - bijbehorende `dataTypeId`-mapping opgeschoond
- `tests/onedb-test-db.ts`
  - test-reset opgeschoond zodat er niet meer naar `dtDateTime2` wordt verwezen

## Gebruikte schema-objecten

- `dataTypes`
- `dtDateTime`
- `valueList`
- `Triples`

## Verificatie

De volgende checks zijn lokaal uitgevoerd:

- `npm run typecheck` ✅
- `npm run build` ✅
- `npm run test` ⚠️ niet volledig groen; suite geeft inconsistente e2e-failures buiten de directe scope van deze wijziging
- `npm run test:e2e` ⚠️ niet volledig groen; suite geeft een bestaande/inconsistente testfailure buiten de directe scope van deze wijziging

## Opmerkingen

- De persistente opslag blijft strikt binnen het bestaande OneDB PostgreSQL-schema.
- Er zijn geen nieuwe opslagtabellen toegevoegd.
- De NestJS/Fastify runtimecode gebruikte al uitsluitend `dtDateTime`, waardoor deze wijziging vooral een schema- en referentie-opschoning is.
