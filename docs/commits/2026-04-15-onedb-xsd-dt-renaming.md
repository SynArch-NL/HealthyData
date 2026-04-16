# OneDB XSD Datatype Table Renaming

## Samenvatting

Deze wijzigingsset brengt de OneDB PostgreSQL-variant en de generieke API in lijn met een nieuwe XSD-gebaseerde `dt*`-naamgeving, zonder het persistente opslagmodel uit te breiden.

De backend gebruikt nu de actieve datatypefamilie:

- `dtShort`
- `dtInt`
- `dtLong`
- `dtDecimal`
- `dtInteger`
- `dtFloat`
- `dtDouble`
- `dtDate`
- `dtTime`
- `dtDateTime`
- `dtString`
- `dtBoolean`
- `dtBinary`

Daarbij is de API-code volledig herijkt op deze nieuwe tabelnamen en `dataTypes`-ids, zodat reads, writes, RDF-term parsing en tests weer consistent op hetzelfde OneDB-schema werken.

## Opgenomen wijzigingen

- `sql/OneDB Postgres.sql`
  - actieve `dt*`-tabellen vervangen door de nieuwe XSD-gebaseerde naamset
  - `dataTypes` seed aangepast naar ids `1..13`
  - bootstrap robuuster gemaakt voor bestaande databases door datatype-rows en kolomtypes te normaliseren
- `sql/OneDB Deduplicate Existing Values.sql`
  - onderhoudslijst aangepast naar de nieuwe actieve `dt*`-tabellen
- `src/infrastructure/onedb-values/`
  - centrale typed-value mapping herwerkt naar de nieuwe `dt*`-familie
  - string/uri-opslag geconsolideerd op `dtString`
  - boolean-opslag geconsolideerd op `dtBoolean`
  - ondersteuning toegevoegd voor `short`, `int`, `long`, `decimal` en `time`
- `src/infrastructure/onedb-triples/`
  - triple datatype-set uitgebreid met de nieuwe expliciete integerfamilie en `time`
  - RDF-semantiek en fallback-inferentie aangepast aan `dtShort`, `dtInteger`, `dtString`, `dtBoolean`, enzovoort
- `src/api/triples/`
  - RDF parser en OpenAPI-contract uitgebreid naar `xsd:short`, `xsd:int`, `xsd:long`, `xsd:decimal` en `xsd:time`
  - ambigue string-literals geven nu ook expliciete fouten voor time-achtige lexical forms
- `tests/`
  - unit- en e2e-tests bijgewerkt naar de nieuwe datatype-ids, tabelnamen en round-trip verwachtingen
  - testbootstrap reset nu uitsluitend de nieuwe actieve `dt*`-tabellen
- `README.md`
  - documentatie herschreven zodat de repositorybeschrijving overeenkomt met de nieuwe schema-variant

## Gebruikte schema-objecten

- `Triples`
- `valueList`
- `dataTypes`
- `dtShort`
- `dtInt`
- `dtLong`
- `dtDecimal`
- `dtInteger`
- `dtFloat`
- `dtDouble`
- `dtDate`
- `dtTime`
- `dtDateTime`
- `dtString`
- `dtBoolean`
- `dtBinary`

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run test`
- `npm run build`

## Opmerkingen

- Deze wijziging migreert de actieve schema-definitie en applicatielaag, maar introduceert geen nieuwe opslagtabellen.
- `dtString` wordt nu gedeeld door gewone strings, IRI-opslag en `xsd:anyURI`-literals; RDF-termsoort en datatype blijven onderscheiden via triples.
- `dtTime` gebruikt PostgreSQL `time`, dus timezone-informatie wordt daar bewust niet persistent opgeslagen.
