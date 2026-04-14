# OneDB Typed Values Infrastructure

## Samenvatting

Deze wijzigingsset voegt een typed-value infrastructuurlaag toe bovenop het bestaande OneDB PostgreSQL-schema, zonder nieuwe opslagtabellen te introduceren.

De backend kan nu primitieve waarden opslaan en teruglezen via de bestaande OneDB-structuren `dataTypes`, `valueList` en de relevante `dt*`-tabellen. De keuze van de onderliggende `dt*`-tabel is gecentraliseerd in code, zodat de rest van de applicatie niet direct aan een specifieke opslagtafel gekoppeld hoeft te zijn.

## Opgenomen wijzigingen

- `src/infrastructure/db/database.service.ts`
  - expliciete transacties toegevoegd voor write-paden
- `src/infrastructure/onedb-values/`
  - nieuwe module, mapping, types, repository en read/write-services voor OneDB typed values
- `src/app.module.ts`
  - typed-values module geregistreerd in de applicatie
- `README.md`
  - documentatie toegevoegd over datatype-mapping, gebruikte schema-objecten en voorbeeldgebruik
- `tests/onedb-values/`
  - unit tests toegevoegd voor mapping en services
- `tests/onedb-values.e2e-spec.ts`
  - integratietest toegevoegd tegen het bestaande OneDB-schema

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Opmerkingen

- De persistente opslag blijft strikt binnen het bestaande OneDB-schema.
- De huidige mapping ondersteunt `integer`, `string`, `uri` en `boolean` via `dtInt`, `dtVarChar`, `dtNVarCharMax` en `dtBit`.
- `Triples` is in deze iteratie bewust niet uitgebreid; de volgende stap ligt bij semantische koppeling van `valueList`-records via triples.
