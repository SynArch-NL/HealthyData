# Generic OneDB Triple API

## Samenvatting

Deze wijzigingsset werkt de generieke OneDB kern-API verder uit met publieke triple-endpoints bovenop het bestaande PostgreSQL-schema, zonder nieuwe opslagtabellen toe te voegen.

De API exposeert nu generieke create/read-operaties via `POST /triples`, `GET /triples` en `GET /triples/:tripleId`, met semantisch neutrale DTO's, optionele filters en OpenAPI-documentatie. Persistente opslag blijft strikt beperkt tot `Triples`, `valueList`, `dataTypes` en bestaande `dt*`-tabellen.

## Opgenomen wijzigingen

- `src/api/triples/`
  - nieuwe NestJS module, controller, DTO-contracten en request-mapping voor generieke triple-endpoints
- `src/app.setup.ts`
  - gedeelde HTTP-configuratie toegevoegd voor `ValidationPipe`, foutafhandeling en Swagger-registratie
- `src/main.ts`
  - app-bootstrap laat nu de gedeelde HTTP-configuratie en OpenAPI-registratie uitvoeren
- `src/infrastructure/onedb-triples/`
  - generieke filterondersteuning toegevoegd voor reads op `Triples`
  - service uitgebreid met create/read-operaties voor neutrale triple-query's
- `src/infrastructure/onedb-values/`
  - exact-value lookup toegevoegd zodat semantische filters via bestaand `valueList` + `dt*` opslagmodel werken
- `README.md`
  - documentatie toegevoegd over de generieke triple-routes, gebruikte schema-objecten, Linux-compatibiliteit en waarom er bewust geen `/specification`, `/mapping` of `/data` routes zijn
- `tests/`
  - unit- en e2e-tests toegevoegd voor generieke triple-filters, API-contracten en endpointgedrag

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

## Waarom Geen Aparte Specificatie-, Mapping- En Data-Routes

- de kern-API moet semantisch neutraal blijven en triples niet via routenamen inhoudelijk interpreteren
- dezelfde triples kunnen afhankelijk van context als specificatie, mapping of data gelezen worden
- contextuele typing van `openEHR:value` hoort in SHACL of shape-achtige validatie bovenop de kern-API
- schermgerichte of use-case-specifieke composities horen in een aparte compositie-API of applicatielaag

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Opmerkingen

- De persistente opslag blijft strikt binnen het bestaande OneDB PostgreSQL-schema.
- De runtime-keuzes blijven Linux-compatibel: Node.js, TypeScript, NestJS, Fastify en PostgreSQL zonder zware ORM.
- De generieke filters werken via exacte waarde- en `valueList`-selectie en introduceren geen nieuwe persistente structuren.
