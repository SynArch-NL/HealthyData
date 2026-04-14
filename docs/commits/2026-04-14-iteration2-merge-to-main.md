# Iteration2 Merge To Main

## Samenvatting

Deze commit documenteert de functionele afronding van `iteration2` voordat de branch naar `main` wordt gemerged.

`iteration2` levert een uitgewerkte typed-value infrastructuur op bovenop het bestaande OneDB PostgreSQL-schema, zonder uitbreiding van het opslagmodel. De branch voegt centrale datatype-mapping, transacties, read/write-services, tests en documentatie toe, en verfijnt de family-keuze voor integer-, tekst- en numeric-opslag.

## Opgenomen iteratie-commits

- `fd34b54` — `Add OneDB typed value infrastructure`
- `e6867ae` — `Refine OneDB typed value family mapping`

## Functionele uitkomst van de merge

Na merge naar `main` bevat de backend:

- typed-value opslag via bestaande OneDB-tabellen zoals `valueList`, `dtTinyInt`, `dtSmallInt`, `dtInt`, `dtBigInt`, `dtNumeric`, `dtChar`, `dtVarChar`, `dtNChar`, `dtNVarChar`, `dtNVarCharMax` en `dtBit`
- best-fit integer-opslag op basis van de concrete waarde
- best-fit tekst-opslag binnen de bestaande char/varchar/nchar/nvarchar-familie
- expliciete numeric-opslag via `dtNumeric`
- een opgeschoonde PostgreSQL-schemavariant waarin `dtDecimal` alleen nog als legacy-comment voorkomt
- unit tests en integratietests die de typed-value round-trips tegen het OneDB-schema verifiëren

## Verificatie

De relevante checks voor deze iteratie zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Opmerkingen

- De merge is bedoeld als functionele afronding van iteratie 2.
- De backendcode verwijst niet langer actief naar `dtDecimal`.
- De volgende logische stap na deze merge is een service-laag boven `Triples`, zodat typed values direct in subject-predicate-object flows gebruikt kunnen worden.
