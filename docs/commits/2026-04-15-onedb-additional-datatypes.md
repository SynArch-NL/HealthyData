# OneDB Additional Datatypes

## Samenvatting

Deze wijzigingsset breidt de generieke OneDB API uit met aanvullende expliciete literal-datatypen, volledig binnen het bestaande OneDB PostgreSQL-schema en zonder nieuwe opslagtabellen toe te voegen.

De backend ondersteunt nu naast de bestaande `boolean`, `integer`, `numeric`, `dateTime`, `string` en `uri` ook expliciete `double`, `float`, `date` en `hexBinary` literals. Tegelijk is `dtVarBinary` verwijderd uit de actieve PostgreSQL-variant van het schema en uit de API-code, zodat binaire literals uitsluitend via `dtBinary` lopen.

## Opgenomen wijzigingen

- `sql/OneDB Postgres.sql`
  - `dtVarBinary` verwijderd uit de actieve PostgreSQL-schema-opbouw
  - `dataTypes` seed en unieke-constraint loop opgeschoond
- `sql/OneDB Deduplicate Existing Values.sql`
  - onderhoudslijst opgeschoond zodat `dtVarBinary` niet meer als actief schema-object wordt behandeld
- `src/infrastructure/onedb-values/`
  - typed-value mapping uitgebreid met `dtFloat`, `dtReal`, `dtDate` en `dtBinary`
  - validatie en normalisatie toegevoegd voor `double`, `float`, `date` en `hexBinary`
  - read-laag uitgebreid voor correcte round-trip van `dtDate` en `dtBinary`
- `src/infrastructure/onedb-triples/`
  - triple-typen en semantische defaults uitgebreid voor de extra literal-datatypen
  - expliciete RDF-datatype-metadata blijft via triples vastgelegd
- `src/api/triples/`
  - RDF parser en OpenAPI-contract uitgebreid met `xsd:double`, `xsd:float`, `xsd:date` en `xsd:hexBinary`
  - ambigue literal-invoer geeft nu expliciete fouten voor datum- en niet-integer numerieke vormen
- `tests/`
  - unit- en e2e-tests uitgebreid voor de nieuwe datatypefamilies en voor de `dtVarBinary`-opschoning
- `README.md`
  - documentatie bijgewerkt voor de nieuwe datatype-mapping en het verwijderen van `dtVarBinary`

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
- `dtChar`
- `dtVarChar`
- `dtNChar`
- `dtNVarChar`
- `dtNVarCharMax`
- `dtBit`
- `dtBinary`

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run test`
- `npm run build`

## Opmerkingen

- `xsd:dateTime` bleef al actief ondersteund via `dtDateTime`; deze wijziging bouwt daarop voort en documenteert dat explicieter.
- `xsd:decimal` blijft bewust beperkt door `dtNumeric numeric(18,0)` en accepteert daarom nog steeds alleen gehele getallen.
- Binaire literals lopen in deze PostgreSQL-variant nu uitsluitend via `dtBinary`; `dtVarBinary` wordt niet meer gebruikt.
