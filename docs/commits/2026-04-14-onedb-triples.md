# OneDB Triple Repository And Service

## Samenvatting

Deze wijzigingsset voegt een generieke triple-infrastructuur toe bovenop het bestaande OneDB PostgreSQL-schema, zonder nieuwe opslagtabellen te introduceren.

De backend kan nu RDF-achtige triples opslaan in `Triples`, waarbij `subjectId`, `predicateId` en `objectId` altijd verwijzen naar `valueList.id`. De onderliggende typed values blijven opgeslagen in de bestaande `dt*`-tabellen via de al aanwezige typed-value infrastructuur.

## Opgenomen wijzigingen

- `src/infrastructure/onedb-triples/`
  - nieuwe module, types, repository en service voor generieke OneDB-triples
- `src/infrastructure/onedb-values/value-storage.service.ts`
  - transactioneel hergebruik toegevoegd zodat triple-creatie atomair `valueList`- en `Triples`-writes kan uitvoeren
- `src/app.module.ts`
  - triples module geregistreerd in de applicatie
- `README.md`
  - documentatie toegevoegd over gebruikte schema-objecten, expanded triples en index-advies
- `tests/onedb-triples/`
  - unit tests toegevoegd voor repository- en servicelogica
- `tests/onedb-triples.e2e-spec.ts`
  - integratietests toegevoegd voor writes, reads en expanded triple-resolutie tegen het bestaande OneDB-schema

## Gebruikte schema-objecten

- `Triples`
- `valueList`
- `dataTypes`
- `dtTinyInt`
- `dtSmallInt`
- `dtInt`
- `dtBigInt`
- `dtNumeric`
- `dtChar`
- `dtVarChar`
- `dtNChar`
- `dtNVarChar`
- `dtNVarCharMax`
- `dtBit`

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Opmerkingen

- De persistente opslag blijft strikt binnen het bestaande OneDB-schema.
- De opslaglaag blijft generiek en maakt geen aannames over openEHR-runtime-semantiek.
- Zowel literals als resource-achtige URI-waarden kunnen als triple-object worden opgeslagen en expanded teruggelezen.
