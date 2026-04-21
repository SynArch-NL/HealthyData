# Local Dev Workflow And Fixtures

## Samenvatting

Deze wijzigingsset voegt een eenvoudige en reproduceerbare lokale ontwikkelworkflow toe voor de generieke OneDB kern-API.

De repository bevat nu een compacte Docker Compose setup met PostgreSQL en de API, een schema-init pad voor het bestaande OneDB PostgreSQL-schema, generieke seed/fixture scripts, npm scripts voor ontwikkelen en integratietests, en een eenvoudige Postman collection om de generieke API-flow lokaal direct te kunnen testen.

## Opgenomen wijzigingen

- `docker-compose.yml`
  - compacte ontwikkelstack toegevoegd met alleen `postgres` en `api`
  - healthchecks en volume-mounts toegevoegd voor reproduceerbare lokale starts
- `Dockerfile`
  - lichte Node.js runtime toegevoegd voor de API-container
- `docker/postgres/initdb/`
  - init-script toegevoegd dat het bestaande `sql/OneDB Postgres.sql` schema toepast
- `sql/fixtures/`
  - idempotente generieke fixtures toegevoegd voor minimale datatype-catalogus, generieke URI-values en generieke triples
- `scripts/`
  - `seed.ts` toegevoegd om fixtures in een bestaande OneDB database te laden
  - `run-integration-tests.ts` toegevoegd als eenvoudige integration-test runner
- `package.json`
  - npm scripts toegevoegd voor `dev`, `seed`, `test` en `test:integration`
- `postman/`
  - eenvoudige collection en local environment toegevoegd voor de generieke API-flow
- `README.md`
  - lokale opstartstappen, reset-stappen, seed-flow en directe generieke API-proefstappen toegevoegd
- `tsconfig.json`
  - scriptbestanden meegenomen in TypeScript typecheck

## Gebruikte schema-objecten

- `dataTypes`
- `valueList`
- `Triples`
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

De fixtures zelf schrijven generieke ontwikkeldata via het bestaande OneDB-schema en voegen geen nieuwe opslagstructuren toe.

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:integration`
- `npm run seed`

Daarnaast zijn de Postman JSON-bestanden syntactisch gevalideerd.

## Opmerkingen

- De Docker Compose workflow blijft bewust klein en bevat geen extra infra buiten PostgreSQL en de API.
- Het PostgreSQL init-pad gebruikt het bestaande OneDB schema ongewijzigd.
- De fixturedata blijft generiek en introduceert geen schermgerichte of domeinspecifieke modellen.
- Zoals gebruikelijk bij de officiële PostgreSQL image wordt het init-script alleen automatisch uitgevoerd bij een verse datavolume.
