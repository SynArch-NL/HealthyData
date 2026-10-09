# HealthyData OneDB API MVP

Dit project levert een generieke backend-API bovenop een OneDB-gebaseerd EPD-concept, met PostgreSQL als database en zonder uitbreiding van het opslagmodel buiten het bestaande OneDB-schema.

## Uitgangspunten

- `Node.js + TypeScript`
- `NestJS` met `Fastify`
- `pg` voor controleerbare SQL, zonder zware ORM
- `PostgreSQL`
- `OpenAPI/Swagger`
- Linux-vriendelijke runtime- en testkeuzes

De API blijft nadrukkelijk een service-laag:

- geen directe database-exposure
- geen extra opslagtabellen buiten het OneDB-schema
- geen domeinspecifieke dataset-endpoints in de kern-API
- triples, typed values en validatie worden in code afgehandeld
- inhoudelijke RDF-semantiek blijft primair een verantwoordelijkheid van de applicatielaag bovenop deze generieke API

## Architectuur

```text
src/
  api/                    HTTP controllers en DTO's
  application/services/   use-case services
  infrastructure/db/      PostgreSQL connectie en expliciete SQL
  infrastructure/onedb-values/
  infrastructure/onedb-triples/
  validation/             environment-validatie en pragmatische SHACL-validatie
tests/
sql/
```

Architecturale afbakening van de generieke kern-API staat expliciet beschreven in [docs/architecture/core-api-boundaries.md](./docs/architecture/core-api-boundaries.md).

Voor een uitgeschreven beschrijving van de publieke API-laag, requestflow en integratieafspraken voor andere projecten, zie [docs/api/api-layer.md](./docs/api/api-layer.md). De README blijft het instappunt; de API-beschrijving is het verdiepende naslagwerk.

## OneDB-schema

De bron van waarheid is [`sql/OneDB Postgres.sql`](./sql/OneDB%20Postgres.sql).

Gebruikte persistente schema-objecten:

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

De kern-API voegt geen opslagstructuren toe. Nieuwe logica wordt opgelost in services, mapping en validatie.

Elke waarde wordt per `dt*`-tabel één keer opgeslagen en hergebruikt. Waarden met een vaste grootte zijn uniek via een btree-constraint (`uq_<tabel>_value`). Waarden van variabele lengte (`dtDecimal`, `dtInteger`, `dtString`, `dtBinary`) zijn uniek via een exclusion-constraint over een hash-index (`ex_<tabel>_value`): een btree-indexregel is in PostgreSQL begrensd op 2704 bytes, waardoor langere teksten en binaire waarden met `500` werden geweigerd. Een hash-index bewaart alleen een hashcode en vergelijkt de waarden zelf, zodat lange waarden alleen nog door de requestbodylimiet worden begrensd. Het schema zet bestaande databases bij een herhaalde toepassing om; de waarden blijven behouden.

## Typed values

De typed-value laag schrijft altijd via:

1. de juiste `dt*`-tabel
2. `valueList(dataTypeId, valueId)`
3. optioneel `Triples` wanneer de waarde onderdeel is van een triple

### Mapping

| API/RDF input | `dataTypeId` | Tabel |
| --- | ---: | --- |
| `short` / `xsd:short` | `1` | `dtShort` |
| `int` / `xsd:int` | `2` | `dtInt` |
| `long` / `xsd:long` | `3` | `dtLong` |
| `decimal`, `numeric`, `xsd:decimal` | `4` | `dtDecimal` |
| `integer` / `xsd:integer` | `5` | `dtInteger` |
| `float` / `xsd:float` | `6` | `dtFloat` |
| `double` / `xsd:double` | `7` | `dtDouble` |
| `date` / `xsd:date` | `8` | `dtDate` |
| `time` / `xsd:time` | `9` | `dtTime` |
| `dateTime` / `xsd:dateTime` | `10` | `dtDateTime` |
| `string`, `uri`, `xsd:string`, `xsd:anyURI` | `11` | `dtString` |
| `boolean` / `xsd:boolean` | `12` | `dtBoolean` |
| `hexBinary` / `xsd:hexBinary` | `13` | `dtBinary` |

Belangrijke keuzes:

- `integer` routeert niet meer naar de kleinst passende integertabel; expliciete `short`, `int` en `long` bestaan nu naast `integer`.
- `decimal` en legacy `numeric` landen beide op `dtDecimal`.
- `string` en `uri` delen `dtString`; eventuele extra semantische afspraken kunnen applicaties zelf als triples modelleren.
- `dateTime` wordt naar UTC genormaliseerd voordat de waarde in `dtDateTime` wordt opgeslagen.
- `time` wordt opgeslagen zonder timezone, passend bij `time` in PostgreSQL.

## Generieke triples

De kern-API exposeert triples bewust alleen via generieke routes:

- `POST /triples`
- `GET /triples`
- `GET /triples/:tripleId`
- `GET /triples/subjects/:subjectValueListId`
- `GET /triples/subjects/:subjectValueListId/predicates/:predicateValueListId`

De HTTP-requestbodylimiet is generiek configureerbaar via `HTTP_BODY_LIMIT_BYTES` (standaard `8388608`, oftewel 8 MiB; maximaal 64 MiB). Dit geldt voor alle routes, waaronder transactionele `POST /triples/batch`; een body boven de ingestelde grens retourneert `413` voordat verwerking of opslag begint.

Alle triple-opslag gebruikt uitsluitend:

- `Triples`
- `valueList`
- `dataTypes`
- bestaande `dt*`-tabellen

`subjectId`, `predicateId` en `objectId` verwijzen altijd naar `valueList.id`.

## SHACL Core-validatie

De productie-write-path gebruikt `shacl-engine@1.1.2` rechtstreeks op RDF uit
OneDB. Eén snapshot bevat gegevens en opgeslagen shapes, inclusief RDF-lijsten,
geneste shapes, logische combinaties, Core-targets, property paths en
`rdfs:subClassOf`-semantiek. Er is geen schemaregister, extra tabel of standaard
domeininhoud. Installeer een complete shape-set in één atomische batch.

Losse writes en beide batchmodi valideren de volledige uiteindelijke graph,
ook indirect geraakte resources. Met `SHACL_INCREMENTAL_VALIDATION=true` valideert een
write alleen de focusknopen waarvan het oordeel door de write kan veranderen, met alles
wat hun validatie leest; een write die de shapes raakt valideert nog steeds volledig
(zie `docs/architecture/incrementele-validatie.md`). Standaard staat dat uit. All-or-nothing commit alles of niets;
best-effort beoordeelt iedere afzonderlijke write als eigen transactie.
Een PostgreSQL-transactielock serialiseert deze writes. Rechtstreekse SQL-writes
buiten de API moeten dezelfde lock respecteren; zij vallen niet onder API-validatie.

Nieuwe routes:

- `GET /validation/capabilities`: engine, ondersteund profiel, `incrementalValidation` en runtimegrenzen (`limits`: `mutationTimeoutMs`, `auditTimeoutMs`, `maxDataTriples` en `workerMaxOldGenerationMb`).
- `POST /validation/dataset`: volledige, niet-mutërende audit.
- `POST /triples/transaction`: `{deleteTripleIds, insert, expectedStateHash, dryRun}`.
  Beveiligd door `x-triple-mutation-token` en `TRIPLE_MUTATION_TOKEN`; zonder
  configuratie gesloten. Begin met `dryRun: true`: het antwoord bevat de
  SHA-256-hash van de exact geraakte subject-graphs, aantallen en validatierapport.
  Gebruik die hash voor commit. Ontbrekende delete-IDs of een verouderde hash
  geven 409. Een commit schrijft binnen de transactie en valideert daarna één keer
  de dataset zoals die geschreven is; een overtreding geeft 400 en rolt de hele
  transactie terug. Een dry run valideert de beoogde eindstand in het geheugen. Alleen exact aangewezen triples en hun interne RDF-annotaties worden
  verwijderd; gedeelde values en andere graphs blijven behouden.

De bestaande subjectroutes blijven adapters. JSON-shapes zijn een legacy
invoervorm; volledige Core-shapes worden als RDF opgeslagen. De GET-shapesroute
behoudt legacy samenvattingen en geeft met `includeGraph=true` ook de volledige
`shapeTriples` terug; de samenvattingen zijn niet de validatiebron.
Rapporten behouden `errors`, `shapeId`, `subject`, `path` en `message`, met
`focusNode`, `sourceShape`, `constraintComponent`, `severity` en geneste `details`.
Alleen Violation blokkeert; Warning/Info staan apart in `warnings`.

SPARQL, scripts, AF, imports en recursieve shapes worden geweigerd.
`InvalidShapesGraph` (400) onderscheidt schemafouten van gegevensovertredingen.
Workerfouten, timeout en triplelimiet geven herkenbare 503-codes en rollback,
nooit een bypass. Het foutantwoord bevat de code in `code` (`ValidationEngineFailure`,
`ValidationTimeout`, `ValidationResourceLimit`) en `retryable`. De worker cachet gecompileerde shapes op inhoudshash, geen data.
Standaard: 30 seconden engine-uitvoering per mutatie, 5 minuten voor een audit,
250.000 opgeslagen triples en een worker-heaplimiet van 512 MiB.
Alle vier zijn configureerbaar via de SHACL-envvariabelen; de heap via
`SHACL_WORKER_MAX_OLD_GENERATION_MB`. Een validatie houdt de hele dataset in het
geheugen van de worker. Met 512 MiB raakt die rond 160.000 triples vol, dus een
hogere `SHACL_MAX_DATA_TRIPLES` vraagt een grotere heap.
`GET /validation/capabilities` meldt alle vier onder `limits`
(`workerMaxOldGenerationMb` voor de heap).

Opslaggrenzen blijven bestaan: geen native blank nodes of taal-tags, geen
willekeurige literal-datatypen, en OneDB kan numerieke/datum-lexicale vormen
normaliseren. Skolemized RDF-lijsten en path-nodes worden in de adapter als
structurele blank nodes behandeld. Bestaande RDF-componentannotaties worden
gelezen; nieuwe writes bewaren ze wanneer primitive opslag de RDF-termsoort of
het datatype zou verliezen. Legacy niet-bewaarde semantiek kan niet achteraf
worden gereconstrueerd. Shapes moeten het concrete opslagcontract volgen.

## Historische SHACL-subset (legacy adapters)

Onderstaande beschrijving documenteert de oudere JSON/summary-adapters; zij
bepaalt **niet** het productie-validatiegedrag, dat hierboven staat.

De backend bevat nu een aparte validatielaag voor een pragmatische SHACL-subset. Dit is nadrukkelijk application/service-logica bovenop dezelfde generieke triple-opslag; er zijn geen extra opslagtabellen of schema-uitbreidingen toegevoegd.

Ondersteund in deze iteratie:

- `sh:targetClass`
- `sh:path`
- `sh:class`
- `sh:nodeKind`
- `sh:datatype`
- `sh:in`
- `sh:minCount`
- `sh:maxCount`

Belangrijke grenzen van deze MVP:

- het is geen volledige SHACL-engine
- shape-definities kunnen expliciet worden meegegeven aan de validation-API
- de architectuur gebruikt nu een `ShapeRepository` als generieke abstractie tussen validatielogica en de bron van shapes
- `ShapeRepository` combineert een code/config-bron met een eerste triple-backed leespad voor ondersteunde SHACL-shapes
- shape-resolutie blijft generiek en werkt op basis van triples en target classes, zonder domeinspecifieke mapping
- `sh:nodeKind` wordt pragmatisch gevalideerd tegen de RDF-termsoort van de aangeboden waarde
- `sh:in` wordt pragmatisch gevalideerd tegen een toegestane waardenlijst
- `sh:class` werkt pragmatisch via expliciete `rdf:type`-triples; er is geen RDFS/OWL-inferentie
- blank-node varianten van `sh:nodeKind` kunnen wel gelezen en beoordeeld worden, maar de huidige kern-API schrijft zelf alleen IRI- en literal-termen
- validatie gebruikt dezelfde bestaande OneDB-opslag: `Triples`, `valueList`, `dataTypes` en de relevante `dt*`-tabellen

Write-path gedrag:

- `POST /triples` valideert de geprojecteerde subject-graph wanneer er relevante shapes voor het subject beschikbaar zijn
- `POST /triples/batch` valideert in `all-or-nothing` modus op de uiteindelijke transactiestand per geraakt subject
- wanneer er geen relevante shapes beschikbaar zijn, blijft de generieke triple-write gewoon toegestaan

Publieke generieke validation-routes:

- `POST /validation/subjects/:subjectValueListId`
  - valideert een bestaand subject tegen een expliciet meegegeven shape-definitie
- `POST /validation/subjects/:subjectValueListId/resolved`
  - valideert een bestaand subject tegen shapes die via `ShapeRepository` zijn geresolved
- `GET /validation/subjects/:subjectValueListId/shapes`
  - geeft de relevante geresolveerde shapes terug en kan optioneel ook de huidige subject-graph tonen

Waarom dit generiek blijft:

- de kern-API exposeert geen domeinspecifieke datasets, schermmodellen of use-case assemblers
- validation-endpoints werken op `valueList.id`, triples en shape-definities, niet op domeinobjecten
- expanded retrieval-routes geven alleen generieke triple-expansie terug voor `subject` en `subject + predicate`
- de shape-bron is geabstraheerd; validatielogica weet niet of een shape uit code, config of triples komt
- de runtime gebruikt hiervoor generieke contracten zoals `ShapeCatalog` en `SubjectGraphRepository`, zodat validatie-orchestratie niet direct aan OneDB/PostgreSQL-SQL vastzit

## Triple-backed shapes

De eerste triple-backed shape-uitleesstap ondersteunt een pragmatisch patroon waarbij shapes zelf als generieke triples kunnen worden opgeslagen:

- `ShapeIRI rdf:type sh:NodeShape`
- `ShapeIRI sh:targetClass ClassIRI`
- `ShapeIRI sh:property PropertyShapeIRI`
- `PropertyShapeIRI sh:path PredicateIRI`
- optioneel:
  - `PropertyShapeIRI sh:class ClassIRI`
  - `PropertyShapeIRI sh:nodeKind NodeKindIRI`
  - `PropertyShapeIRI sh:datatype DatatypeIRI`
  - herhaalde `PropertyShapeIRI sh:in AllowedValue`
  - `PropertyShapeIRI sh:minCount IntegerLiteral`
  - `PropertyShapeIRI sh:maxCount IntegerLiteral`

Daarmee blijft de opslag volledig binnen hetzelfde OneDB-schema:

- `Triples`
- `valueList`
- `dataTypes`
- `dtString` voor shape-, predicate-, class- en datatype-IRI's
- `dtString` en de overige bestaande literal-tabellen voor `sh:in`-waarden
- de relevante numerieke `dt*`-tabellen voor `sh:minCount` en `sh:maxCount`

Belangrijke pragmatische keuze:

- `sh:in` wordt in de triple-backed MVP gelezen als herhaalde `sh:in`-triples op een property-shape, niet als volledige RDF-collectie/lijstparser

Deze stap is bewust beperkt tot de ondersteunde SHACL-subset. Een volgende iteratie kan hierop voortbouwen met uitgebreidere constrainttypen en rijkere shape-resolutie, zonder de kern-API domeinspecifiek te maken.

## Betrouwbaarheid en consistentie

Deze iteratie scherpt de kern-API verder aan zonder de functionele scope uit te breiden:

- handled `HttpException`-responses met `5xx` worden nu als handled warnings gelogd, terwijl echte onverwachte fouten error-logging houden
- gedeelde RDF metadata-resolutie voor triple reads en subject-graph reads zit nu op één plek, zodat semantische interpretatie consistent blijft
- batch error-mapping gebruikt één gedeelde helper, zodat request-mapping en runtime-verwerking dezelfde status- en message-regels volgen
- expliciete shape-invoer bewaakt nu ook dat `minCount` niet groter mag zijn dan `maxCount`

Resterend schema-inherent risico binnen het bestaande OneDB-model:

- `valueList.valueId` kan door het polymorfe ontwerp niet met een gewone foreign key naar alle `dt*`-tabellen tegelijk worden afgedwongen
- daardoor blijven read-time integriteitschecks nodig om dangling combinaties tussen `valueList` en de relevante `dt*`-tabel vroeg zichtbaar te maken
- `Triples.subjectId`, `Triples.predicateId` en `Triples.objectId` zijn wel foreign keys naar `valueList`, maar de semantische juistheid van die verwijzingen blijft een verantwoordelijkheid van de service- en validatielaag

### RDF-semantiek

De kern-API schrijft geen extra interne metadata-triples meer weg om RDF-semantiek af te dwingen. Applicaties die namespace-, prefix- of andere RDF-afspraken expliciet willen vastleggen, kunnen die triples zelf opslaan via dezelfde generieke endpoints.

Ondersteunde RDF literal-datatypes:

- `xsd:string`
- `xsd:boolean`
- `xsd:short`
- `xsd:int`
- `xsd:long`
- `xsd:integer`
- `xsd:decimal`
- `xsd:double`
- `xsd:float`
- `xsd:date`
- `xsd:time`
- `xsd:anyURI`
- `xsd:dateTime`
- `xsd:hexBinary`

## Voorbeelden

Legacy create-vorm:

```json
{
  "subject": { "type": "uri", "value": "https://example.org/Patient/55" },
  "predicate": { "type": "uri", "value": "https://example.org/openEHR/value" },
  "object": { "type": "boolean", "value": true }
}
```

Turtle-achtige create-vorm:

```json
{
  "subject": { "term": "<https://example.org/Observation/77>" },
  "predicate": { "term": "<https://example.org/openEHR/value>" },
  "object": { "term": "\"13:45:00\"^^xsd:time" }
}
```

Expanded output:

```ts
{
  tripleId: '44',
  subjectValueListId: '101',
  predicateValueListId: '102',
  objectValueListId: '103',
  subject: {
    valueListId: '101',
    dataTypeId: 11,
    dataType: 'dtString',
    rawValue: 'https://example.org/fhir/Patient/42',
    rdfTermType: 'iri',
    rdfTerm: '<https://example.org/fhir/Patient/42>'
  },
  predicate: {
    valueListId: '102',
    dataTypeId: 11,
    dataType: 'dtString',
    rawValue: 'https://example.org/openEHR/value',
    rdfTermType: 'iri',
    rdfTerm: '<https://example.org/openEHR/value>'
  },
  object: {
    valueListId: '103',
    dataTypeId: 12,
    dataType: 'dtBoolean',
    rawValue: true,
    rdfTermType: 'literal',
    rdfDatatype: 'xsd:boolean',
    rdfTerm: 'true'
  }
}
```

## Ontwikkelen

Installeren:

```bash
npm install
```

Ontwikkelserver:

```bash
npm run start:dev
```

Of korter:

```bash
npm run dev
```

Build:

```bash
npm run build
```

Typecheck:

```bash
npm run typecheck
```

Tests:

```bash
npm run test
```

Integratietests tegen een lokale PostgreSQL-instance:

```bash
npm run test:integration
```

Generieke fixtures opnieuw inladen:

```bash
npm run seed
```

Swagger:

- UI: `/docs`
- OpenAPI JSON: `/docs/openapi.json`

## Lokale Docker workflow

Voor een reproduceerbare ontwikkelstart vanuit een schone omgeving:

1. Start de stack:

```bash
docker compose up --build
```

2. Wacht tot beide services healthy zijn:
   - PostgreSQL op `localhost:5432`
   - API op `http://localhost:3000`

3. Test direct de generieke API-flow:
   - Swagger UI: `http://localhost:3000/docs`
   - Health: `curl http://localhost:3000/health`
   - Query seeded triples:

```bash
curl "http://localhost:3000/triples?subjectType=uri&subjectValue=https://example.org/resources/observation-1"
```

4. Reset naar een volledig schone lokale staat wanneer nodig:

```bash
docker compose down -v
```

Deze workflow blijft bewust klein:

- `postgres` initialiseert het bestaande OneDB schema via `docker/postgres/initdb/10-onedb-schema.sh`
- `api` start NestJS + Fastify en draait idempotent `npm run seed` voor generieke fixtures
- er zijn geen extra infra-services, projecties of schermspecifieke helperlagen

## Generieke fixtures

De seed-flow gebruikt alleen bestaande OneDB-opslagobjecten:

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

De fixtures bestaan uit:

- `sql/fixtures/10-minimal-datatype-catalog.sql`
- `sql/fixtures/20-generic-uri-values.sql`
- `sql/fixtures/30-generic-triples.sql`

Ze zijn idempotent en blijven generiek:

- minimale datatype-catalogus
- generieke URI-values
- generieke triples voor ontwikkel- en testdoeleinden

Er worden bewust geen schermmodellen, use-case-specifieke composities of domeinspecifieke datasets geseed.

## API Collection

Er is een eenvoudige Postman-collection toegevoegd:

- collection: [postman/HealthyData OneDB Core API.postman_collection.json](./postman/HealthyData%20OneDB%20Core%20API.postman_collection.json)
- environment: [postman/HealthyData Local.postman_environment.json](./postman/HealthyData%20Local.postman_environment.json)

Daarmee kun je direct:

- `GET /health`
- `GET /docs/openapi.json`
- een seeded subject generiek opvragen via `GET /triples`
- een generieke triple schrijven via `POST /triples`
- een batch schrijven via `POST /triples/batch`

## Snelle generieke API-flow

Na `docker compose up --build` kun je meteen deze flow lopen:

1. Controleer health:

```bash
curl http://localhost:3000/health
```

2. Lees seeded generieke triples:

```bash
curl "http://localhost:3000/triples?subjectType=uri&subjectValue=https://example.org/resources/observation-1"
```

3. Schrijf een nieuwe generieke triple:

```bash
curl -X POST http://localhost:3000/triples \
  -H "Content-Type: application/json" \
  -d '{
    "subject": { "type": "uri", "value": "https://example.org/resources/observation-demo" },
    "predicate": { "type": "uri", "value": "https://example.org/predicates/status" },
    "object": { "type": "string", "value": "review" }
  }'
```

4. Draai integratietests tegen dezelfde lokale PostgreSQL-server:

```bash
docker compose exec api npm run test:integration
```

## Testbootstrap

De e2e-tests blijven Linux- en CI-vriendelijk:

- ze gebruiken alleen PostgreSQL en de schemafile uit `sql/`
- ze passen het schema idempotent toe
- ze resetten alleen de mutabele OneDB-tabellen tussen tests
- ze vertrouwen uitsluitend op `dataTypes`, `valueList`, `Triples` en de actieve `dt*`-tabellen

## Niet in scope

- domeinspecifieke EPD-endpoints in de kern-API
- schermmodellen of compositie-endpoints
- uitbreiding van het opslagmodel met extra tabellen
- zware ORM-abstrahering over OneDB heen

## Kern-API grenzen

Wat in de kern-API hoort:

- generieke triple-opslag en -uitlezing boven `Triples`, `valueList`, `dataTypes` en de bestaande `dt*`-tabellen
- generieke mapping van RDF-achtige termen naar typed values
- generieke validatie- en shape-resolutiepatronen
- OpenAPI-contracten voor generieke endpoints

Wat erbuiten valt:

- schermgerichte endpoints
- view assemblers
- domeinspecifieke runtime-use-cases
- aparte endpointfamilies voor inhoudelijke interpretaties zoals datasets, specificaties of mappings
