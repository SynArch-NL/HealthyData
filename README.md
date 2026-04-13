# HealthyData OneDB API MVP

Dit project zet een eerste backend-API neer voor een OneDB-gebaseerd EPD-concept, met PostgreSQL als database en zonder uitbreiding van het opslagmodel uit [`sql/OneDB Postgres.sql`](./sql/OneDB%20Postgres.sql).

## Doel

De API is expliciet opgezet als service-laag bovenop OneDB:

- geen directe database-exposure
- geen extra domeintabellen buiten het bestaande OneDB-schema
- wel duidelijke applicatie-, validatie- en infrastructuurlagen
- klaar om later domeinservices toe te voegen die OneDB-triples vertalen naar stabiele API-contracten

## Waarom deze stack

- `Node.js + TypeScript`: breed open source ecosysteem, snelle iteratie en sterke typeveiligheid voor service-lagen.
- `NestJS`: geeft een heldere modulaire structuur voor API, application services en infrastructuur zonder zware framework-magie.
- `Fastify`: lichtgewicht en snel HTTP-platform, goed passend bij Linux deployments en resource-efficiënte services.
- `pg`: directe, controleerbare SQL naar PostgreSQL zonder ORM-abstrahering die het OneDB-opslagmodel verstopt.
- `PostgreSQL`: volwassen open source database die goed aansluit op Linux-omgevingen en het aangeleverde OneDB-schema.

Voor OneDB is dit passend omdat het schema leidend blijft, terwijl de API verantwoordelijk wordt voor validatie, foutafhandeling, logging en toekomstige domeinvertaling.

## Architectuur

```text
src/
  api/                    HTTP controllers en modules
  application/services/   use-case georiënteerde services
  domain/                 domeintypes en contracts
  infrastructure/db/      PostgreSQL connectie en query-uitvoering
  validation/             environment-validatie
  common/                 generieke foutafhandeling en logging helpers
tests/                    e2e tests
```

## Huidige scope

De MVP bevat bewust alleen:

- een werkend `GET /health` endpoint
- PostgreSQL-configuratie via environment variables
- een basis `DatabaseService` voor expliciete SQL-query's
- nette foutafhandeling met uniforme JSON-fouten
- testbasis voor de health-check

Nog niet aanwezig:

- EPD-domeinendpoints
- write-flows op `Triples`, `valueList` of `dt*` tabellen
- migraties die het OneDB-opslagmodel uitbreiden

## OneDB-uitgangspunt

Het bestaande schema in [`sql/OneDB Postgres.sql`](./sql/OneDB%20Postgres.sql) blijft de bron van waarheid. Toekomstige domeinservices horen te werken met de bestaande tabellen:

- `dataTypes`
- `valueList`
- `Triples`
- de verschillende `dt*` waarde-tabellen

Deze repository voegt geen extra opslagtabellen toe.

## Configuratie

Kopieer `.env.example` naar `.env` en vul minimaal de PostgreSQL-waarden in. De applicatie leest `.env` automatisch in bij het opstarten:

```bash
NODE_ENV=development
HOST=0.0.0.0
PORT=3000
DB_HOST=127.0.0.1
DB_PORT=5432
DB_NAME=onedb
DB_USER=onedb
DB_PASSWORD=change-me
DB_SSL=false
```

## Scripts

- `npm run start:dev`: start lokale development server
- `npm run build`: compileer TypeScript naar `dist/`
- `npm run start:prod`: start de gebouwde app
- `npm run test`: draai tests
- `npm run test:e2e`: draai e2e tests
- `npm run typecheck`: valideer TypeScript types

## Health endpoint

`GET /health`

Voorbeeld response:

```json
{
  "status": "ok",
  "service": "onedb-epd-api",
  "timestamp": "2026-04-12T21:00:00.000Z",
  "database": {
    "status": "ok",
    "latencyMs": 3
  }
}
```

Als PostgreSQL niet bereikbaar is, retourneert het endpoint `503 Service Unavailable`.

## Lokaal starten

```bash
npm install
npm run start:dev
```

Daarna:

```bash
curl http://localhost:3000/health
```
