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
- generieke `POST /triples`, `GET /triples` en `GET /triples/:tripleId` endpoints
- PostgreSQL-configuratie via environment variables
- een basis `DatabaseService` voor expliciete SQL-query's
- nette foutafhandeling met uniforme JSON-fouten
- OpenAPI/Swagger-contracten op `/docs` en `/docs/openapi.json`
- tests voor health, typed values en generieke triples

Nog niet aanwezig:

- EPD-domeinendpoints
- migraties die het OneDB-opslagmodel uitbreiden

## OneDB-uitgangspunt

Het bestaande schema in [`sql/OneDB Postgres.sql`](./sql/OneDB%20Postgres.sql) blijft de bron van waarheid. Toekomstige domeinservices horen te werken met de bestaande tabellen:

- `dataTypes`
- `valueList`
- `Triples`
- de verschillende `dt*` waarde-tabellen

Deze repository voegt geen extra opslagtabellen toe.

## OneDB triples infrastructuur

De backend bevat nu ook een generieke triple-laag bovenop het bestaande OneDB-schema.

Gebruikte schema-objecten in deze iteratie:

- `Triples`
- `valueList`
- `dataTypes`
- `dtTinyInt`
- `dtSmallInt`
- `dtInt`
- `dtBigInt`
- `dtNumeric`
- `dtDateTime`
- `dtChar`
- `dtVarChar`
- `dtNChar`
- `dtNVarChar`
- `dtNVarCharMax`
- `dtBit`

De triple-opslag blijft bewust generiek:

- `subjectId`, `predicateId` en `objectId` verwijzen altijd naar `valueList.id`
- de opslaglaag weet niets van openEHR behalve datatype- en URI-conventies
- zowel specificatie-triples als data-triples kunnen worden opgeslagen
- `object` wordt niet geforceerd naar literal of resource; beide lopen via dezelfde `valueList` + `dt*` route
- bestaande RDF-termen en bestaande triples worden hergebruikt zodra dezelfde opslagrepresentatie al aanwezig is
- RDF-termsoort en literal-datatype worden voor nieuwe writes als aanvullende metadata-triples in `Triples` geregistreerd, zodat IRI en literal ook bovenop dezelfde tekst-opslag onderscheidbaar blijven

### Generieke triple-API

De kern-API exposeert triples bewust alleen via generieke routes:

- `POST /triples`
- `GET /triples`
- `GET /triples/:tripleId`

Deze routes gebruiken uitsluitend de bestaande schema-objecten:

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

Waarom er bewust geen `/specification`, `/mapping` of `/data` routes zijn:

- dezelfde OneDB-triples kunnen in verschillende contexten als specificatie, mapping of data worden gelezen
- de kern-API moet semantisch neutraal blijven en geen interpretatie in routenamen hard coderen
- `openEHR:value` blijft generiek; contextuele typing hoort in SHACL of shape-achtige validatie bovenop deze API
- use-case- of schermgerichte composities horen in een aparte compositie-API of applicatielaag

`GET /triples` ondersteunt optionele generieke filters zonder aparte endpointfamilies:

- exacte selectie op `tripleId`
- exacte selectie op `subjectId`, `predicateId`, `objectId` (`valueList.id`)
- semantisch neutrale selectie op `subjectType` + `subjectValue`
- semantisch neutrale selectie op `predicateType` + `predicateValue`
- semantisch neutrale selectie op `objectType` + `objectValue`
- paginering via `limit` en `offset`

Voor create-input ondersteunt de API nu drie vormen:

- legacy `type` + `value`
- Turtle-achtige RDF-termen via `term`
- gestructureerde RDF-termen via `termType`, `value` en optioneel `datatype`

Voorbeeld create-request in Turtle-achtige vorm:

```json
{
  "subject": {
    "term": "<https://example.org/Patient/55>"
  },
  "predicate": {
    "term": "<https://example.org/openEHR/value>"
  },
  "object": {
    "term": "2"
  }
}
```

Voorbeeld create-request met expliciete RDF-datatype-aanduiding:

```json
{
  "subject": {
    "term": "<https://example.org/Observation/77>"
  },
  "predicate": {
    "term": "<https://example.org/recordedAt>"
  },
  "object": {
    "term": "\"2026-04-15T13:45:00Z\"^^xsd:dateTime"
  }
}
```

Legacy create-request blijft voorlopig ondersteund:

```json
{
  "subject": {
    "type": "uri",
    "value": "https://example.org/Patient/55"
  },
  "predicate": {
    "type": "uri",
    "value": "https://example.org/openEHR/value"
  },
  "object": {
    "type": "boolean",
    "value": true
  }
}
```

Bij gestructureerde literal-invoer zonder datatype inferreert de API alleen ondubbelzinnige JSON-typen:

- JSON `true` / `false` -> RDF boolean
- JSON integer `2` -> RDF integer

Een string zoals `"2"` of `"2026-04-15T13:45:00Z"` wordt bewust afgewezen als die op een ander RDF-literaltype lijkt, zodat callers expliciet `term`, `datatype` of legacy `type` moeten gebruiken.

Omdat `valueList` en de tekst-`dt*` tabellen lexicale opslag delen, registreert de API bij nieuwe writes extra metadata-triples per triple-component:

- component-URI -> `urn:healthydata:onedb:meta:rdf-term-kind` -> `urn:healthydata:onedb:meta:rdf-term-kind:iri|literal`
- component-URI -> `urn:healthydata:onedb:meta:rdf-datatype` -> datatype-IRI zoals `http://www.w3.org/2001/XMLSchema#dateTime`

Die metadata wordt eveneens alleen via `Triples`, `valueList`, `dataTypes` en bestaande `dt*` tabellen opgeslagen; er komen geen extra opslagtabellen bij.

Voorbeeld query:

```text
GET /triples?subjectType=uri&subjectValue=https://example.org/Observation/77&predicateType=uri&predicateValue=https://example.org/hasStatus
```

### Triple services

- `TripleRepository`
  - schrijft en leest rechtstreeks tegen `Triples`
  - ondersteunt `insertTriple`, `findTripleById`, `findBySubject`, `findByPredicate`, `findByObject`, `findBySubjectAndPredicate` en generieke filterreads
  - voorkomt dubbele triple-rows via een unieke combinatie van `subjectId`, `predicateId` en `objectId`
- `TripleService`
  - gebruikt `ValueStorageService` om ruwe subject/predicate/object-waarden eerst op te slaan in `valueList` en de relevante `dt*`-tabel
  - gebruikt daarna `Triples` om de verwijzingen vast te leggen
  - registreert daarnaast per component aanvullende metadata-triples voor RDF-termsoort en, bij literals, datatype
  - gebruikt `ValueLookupService` om semantische filters neutraal naar bestaande `valueList`/`dt*` records te resolven
  - levert expanded triples terug met zowel de triple-id's als opgeloste `valueList`-payloads en teruggelezen RDF-semantiek

Expanded output heeft deze vorm:

```ts
{
  tripleId: '44',
  subjectValueListId: '101',
  predicateValueListId: '102',
  objectValueListId: '103',
  subject: { valueListId: '101', dataTypeId: 13, dataType: 'dtVarChar', rawValue: 'https://example.org/fhir/Patient/42', rdfTermType: 'iri', rdfTerm: '<https://example.org/fhir/Patient/42>' },
  predicate: { valueListId: '102', dataTypeId: 13, dataType: 'dtVarChar', rawValue: 'https://example.org/openEHR/value', rdfTermType: 'iri', rdfTerm: '<https://example.org/openEHR/value>' },
  object: { valueListId: '103', dataTypeId: 17, dataType: 'dtBit', rawValue: true, rdfTermType: 'literal', rdfDatatype: 'xsd:boolean', rdfTerm: 'true' }
}
```

Voorbeeldgebruik:

```ts
const createdTriple = await tripleService.createTripleFromRawValues(
  'https://example.org/fhir/Patient/42',
  'https://example.org/openEHR/value',
  true,
  {
    subject: 'uri',
    predicate: 'uri',
    object: 'boolean',
  },
);

const triplesForSubject = await tripleService.getExpandedTriplesBySubject(
  createdTriple.subjectValueListId,
);
```

### Index-advies

Het schema maakt nu al de volgende PostgreSQL-indexen aan:

- `Triples(subjectId)`
- `Triples(predicateId)`
- `Triples(objectId)`

Voor productie-readpaden van deze triple-service zijn daarnaast vooral de volgende samengestelde indexen logisch om te overwegen:

- `Triples(subjectId, predicateId)` voor `findBySubjectAndPredicate(...)`
- `Triples(predicateId, objectId)` voor toekomstige predicate-object filters
- eventueel `Triples(subjectId, objectId)` als workload vaak subject-object combinaties leest

Deze iteratie voegt die samengestelde indexen niet automatisch toe, zodat het bestaande OneDB-opslagmodel en deploymentbeheer leidend blijven.

## Typed values in OneDB

De backend bevat nu een kleine infrastructuurlaag die typed values opslaat en leest zonder dat callers direct de onderliggende `dt*`-tabel hoeven te kennen.

Gebruikte schema-objecten in deze iteratie:

- `dataTypes`
- `valueList`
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

`Triples` blijft ongewijzigd in het schema en wordt in volgende iteraties gebruikt om subject-predicate-object relaties te leggen naar de `valueList`-records die deze laag oplevert.

### Datatype-mapping

De mapping is expliciet in code vastgelegd en volgt rechtstreeks uit [`sql/OneDB Postgres.sql`](./sql/OneDB%20Postgres.sql):

| Semantische input | OneDB `dataTypeId` | Tabel | Keuze |
| --- | ---: | --- | --- |
| `integer` `0..255` | `1` | `dtTinyInt` | voor de kleinst passende niet-negatieve integer |
| `integer` `-32768..32767` buiten `dtTinyInt` | `2` | `dtSmallInt` | voor kleinere signed integers |
| `integer` `-2147483648..2147483647` buiten `dtSmallInt` | `3` | `dtInt` | voor reguliere 32-bit integers |
| `integer` binnen PostgreSQL `bigint` buiten `dtInt` | `4` | `dtBigInt` | voor grotere whole numbers |
| expliciete `numeric` input binnen `numeric(18,0)` | `6` | `dtNumeric` | enige ondersteunde numeric-opslag in de backend |
| expliciete `xsd:double` of legacy `double` input | `7` | `dtFloat` | PostgreSQL `double precision`; gebruikt voor expliciete double-literals |
| expliciete `xsd:float` of legacy `float` input | `8` | `dtReal` | PostgreSQL `real`; write-laag normaliseert naar single-precision |
| expliciete `xsd:date` of legacy `date` input | `9` | `dtDate` | kalenderdatum zonder tijd- of timezonecomponent |
| expliciete `xsd:dateTime` input met timezone | `10` | `dtDateTime` | wordt in code naar UTC genormaliseerd en zonder timezone in OneDB opgeslagen |
| ASCII `string` met exact `10` chars | `12` | `dtChar` | voor best-fit vaste ASCII tekstlengte |
| ASCII `string` met `<= 256` chars buiten `dtChar` | `13` | `dtVarChar` | voor variabele ASCII tekst |
| Unicode `string` met exact `10` chars | `14` | `dtNChar` | voor best-fit vaste Unicode tekstlengte |
| Unicode `string` met `<= 256` chars buiten `dtNChar` | `15` | `dtNVarChar` | voor variabele Unicode tekst |
| `string` `> 256` chars | `16` | `dtNVarCharMax` | voor langere tekst; dit schema bevat geen aparte `dtVarCharMax` |
| `uri` | `13` | `dtVarChar` | URIs worden als tekst opgeslagen, maar API valideert wel op absolute URI-vorm |
| `boolean` | `17` | `dtBit` | voor `true` / `false` |
| expliciete `xsd:hexBinary` of legacy `hexBinary` input | `18` | `dtBinary` | binaire payload als `bytea`; `dtVarBinary` is verwijderd uit deze PostgreSQL-variant |

Voor integers kiest de write-laag dus niet meer standaard `dtInt`, maar altijd de kleinst passende OneDB integer-tabel op basis van de concrete waarde.

Voor tekst kiest de write-laag nu ook de best passende OneDB teksttabel binnen de bestaande char/varchar/nchar/nvarchar-familie. Alleen voor strings langer dan `256` tekens is in dit schema maar één passende opslagoptie aanwezig: `dtNVarCharMax`.

Voor de numeric-family ondersteunt de backend alleen `dtNumeric`. De backend gaat er daarmee vanuit dat de oude alternatieve numeric-opslag niet meer gebruikt wordt en later uit het schema kan verdwijnen zonder resterende applicatieafhankelijkheden.

Omdat het schema `numeric(18,0)` gebruikt, accepteert deze infrastructuur voor `numeric` alleen hele getallen met maximaal 18 cijfers. Fractionele waarden zoals `12.34` worden bewust afgewezen, omdat ze niet in het huidige OneDB PostgreSQL-schema passen.

Voor expliciete floating-point literals gebruikt de backend:

- `dtFloat` voor `xsd:double`
- `dtReal` voor `xsd:float`

Niet-integer numerieke literals worden bewust niet automatisch geïnfereerd uit losse JSON-getallen of losse strings. Callers moeten daarvoor expliciet `xsd:float` of `xsd:double` opgeven, zodat ambigue invoer een foutmelding geeft.

Voor `xsd:date` gebruikt de backend `dtDate`. De invoer moet expliciet de lexicale vorm `YYYY-MM-DD` gebruiken. De read-laag levert kalenderdatums ook weer terug als pure datumstring, zonder tijd- of timezonecomponent.

Voor `xsd:dateTime` gebruikt de backend `dtDateTime`. Omdat het OneDB PostgreSQL-schema `timestamp without time zone` gebruikt, eist de API dat callers een expliciete timezone of `Z` meesturen. De write-laag normaliseert vervolgens naar UTC voordat de waarde in `dtDateTime` wordt opgeslagen; de read-laag geeft weer een canonieke UTC ISO-string terug.

Voor binaire literals ondersteunt de backend expliciet `xsd:hexBinary` via `dtBinary`. De payload wordt in PostgreSQL als `bytea` opgeslagen en bij reads weer als canonieke hex-string teruggegeven. Deze PostgreSQL-variant gebruikt geen aparte `dtVarBinary` meer.

Belangrijk: de read-laag rapporteert de OneDB-opslagsoort terug (`dtTinyInt`, `dtSmallInt`, `dtInt`, `dtBigInt`, `dtChar`, `dtVarChar`, `dtNChar`, `dtNVarChar`, `dtNVarCharMax`, enzovoort), niet een afgeleide domeinsemantiek. Daardoor blijft `openEHR:value` generiek en blijft contextuele typing hogerop in mapping/SHACL-achtige validatie.

### Services

- `ValueStorageService`
  - ontvangt een primitieve waarde met datatype-informatie
  - zoekt eerst naar een bestaand herbruikbaar `valueList`-record voor dezelfde RDF-term
  - kiest alleen als fallback de juiste `dt*`-tabel
  - vangt unieke constraint-fouten af en valt dan terug op lookup, zodat gelijktijdige inserts dezelfde term blijven hergebruiken
  - retourneert het hergebruikte of nieuw aangemaakte `valueList.id`
- `ValueReadService`
  - leest op basis van `valueList.id` eerst `dataTypeId` en `valueId`
  - bepaalt daarna de juiste `dt*`-tabel via de centrale mapping
  - retourneert een uniform resultaat `{ valueListId, dataTypeId, dataType, rawValue }`

Het write-pad gebruikt een expliciete PostgreSQL-transactie in de NestJS infrastructuurlaag.

### Deduplicatiegaranties

Het schema bevat nu unieke constraints voor:

- elke gebruikte `dt*`-tabel op kolom `value`
- `valueList("dataTypeId", "valueId")`
- `Triples("subjectId", "predicateId", "objectId")`

Daardoor kan de applicatielaag bestaande RDF-termen en bestaande triples hergebruiken en bij gelijktijdige writes veilig terugvallen op een lookup wanneer PostgreSQL meldt dat de waarde of triple al bestaat.

De schemadefinitie en onderhoudsscripts zijn bewust gescheiden:

- [`sql/OneDB Postgres.sql`](./sql/OneDB%20Postgres.sql) bevat alleen schema-opbouw, constraints en indexen
- [`sql/OneDB Deduplicate Existing Values.sql`](./sql/OneDB%20Deduplicate%20Existing%20Values.sql) is een los onderhoudsscript voor bestaande databases met al aanwezige dubbelen

Voor een lege of nieuwe database is alleen het basisschema nodig. Voor een bestaande database met historische dubbelen moet eerst het deduplicatiescript worden uitgevoerd en daarna het basisschema of de schema-update met unieke constraints.

### Voorbeeldgebruik

```ts
const valueListId = await valueStorageService.storeValue({
  type: 'uri',
  value: 'https://example.org/fhir/Patient/42',
});

const storedValue = await valueReadService.readValue(valueListId);

// {
//   valueListId: '123',
//   dataTypeId: 13,
//   dataType: 'dtVarChar',
//   rawValue: 'https://example.org/fhir/Patient/42'
// }
```

Voor expliciete numeric-opslag:

```ts
await valueStorageService.storeValue({
  type: 'numeric',
  value: '987654',
});
```

Voorbeeldtests staan in:

- [`tests/onedb-values/value-storage.service.spec.ts`](./tests/onedb-values/value-storage.service.spec.ts)
- [`tests/onedb-values/value-read.service.spec.ts`](./tests/onedb-values/value-read.service.spec.ts)
- [`tests/onedb-values.e2e-spec.ts`](./tests/onedb-values.e2e-spec.ts)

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

## E2E Testbootstrap

De e2e-tests gebruiken een herhaalbare bootstrap die Linux- en CI-vriendelijk blijft zonder het OneDB-opslagmodel uit te breiden.

Gebruikte schema-objecten voor de testdatabase en schema-initialisatie:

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

De bootstrap doet bij iedere e2e-run:

- de testomgeving configureren met PostgreSQL-variabelen
- de testdatabase aanmaken als die nog niet bestaat
- `sql/OneDB Postgres.sql` idempotent toepassen
- controleren dat minimaal `dataTypes`, `valueList` en `Triples` aanwezig zijn
- alleen de mutabele OneDB-tabellen resetten tussen tests, terwijl `dataTypes` als referentiedata behouden blijft

Daardoor zijn herhaalde runs robuuster op Linux en in CI, ook wanneer de database vooraf nog leeg of nog niet aangemaakt is.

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

Swagger staat daarna op:

```text
http://localhost:3000/docs
```

## Linux-compatibiliteit

De applicatieruntime blijft Linux-compatibel:

- productiecode gebruikt alleen Node.js, NestJS, Fastify en PostgreSQL
- persistente opslag gebruikt alleen bestaand OneDB-schema in PostgreSQL
- er zijn geen Windows-specifieke runtime-paden of shellscripts in de applicatiecode
- HTTP-, SQL- en Swagger-configuratie zijn platformneutraal
