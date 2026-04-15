# E2E Bootstrap Hardening

## Samenvatting

Deze wijzigingsset maakt de OneDB e2e-testdatabase en schema-bootstrap robuuster voor herhaalde runs op Linux en in CI, zonder het bestaande PostgreSQL-opslagmodel uit te breiden.

De testhelpers zorgen nu expliciet dat de testdatabase bestaat, passen daarna het bestaande `sql/OneDB Postgres.sql` idempotent toe en valideren dat de kern van het OneDB-schema beschikbaar is voordat tests resetten of schrijven.

## Opgenomen wijzigingen

- `tests/onedb-test-db.ts`
  - Linux-compatibele bootstrap toegevoegd die via `pg` eerst de testdatabase aanmaakt als die ontbreekt
  - fallback naar maintenance databases `postgres` en `template1` toegevoegd voor CI-omgevingen
  - idempotente schema-applicatie uitgebreid met een guard op `dataTypes`, `valueList` en `Triples`
  - reset-logica houdt `dataTypes` als referentiedata in stand en reset alleen mutabele OneDB-tabellen
- `tests/onedb-values.e2e-spec.ts`
  - e2e-suite bootstrapt nu expliciet eerst de testdatabase
- `tests/onedb-triples.e2e-spec.ts`
  - e2e-suite bootstrapt nu expliciet eerst de testdatabase
- `tests/triples-api.e2e-spec.ts`
  - e2e-suite bootstrapt nu expliciet eerst de testdatabase
- `README.md`
  - documentatie toegevoegd over de herhaalbare e2e-bootstrap en de gebruikte schema-objecten

## Gebruikte schema-objecten

- `dataTypes`
- `valueList`
- `Triples`
- `dtTinyInt`
- `dtSmallInt`
- `dtInt`
- `dtBigInt`
- `dtNumeric`
- `dtFloat`
- `dtReal`
- `dtDate`
- `dtDateTime`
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
- `npm run test:e2e`
- `npm run test`

## Opmerkingen

- Er zijn geen nieuwe opslagtabellen of migraties toegevoegd; persistente opslag blijft strikt binnen het bestaande OneDB-schema.
- De bootstrap gebruikt alleen Node.js, TypeScript en PostgreSQL-verbindingen via `pg`, en blijft daarmee Linux-compatibel.
