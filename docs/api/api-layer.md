# API-laag Beschrijving

Dit document beschrijft de publieke API-laag van HealthyData OneDB Core API. Het is bedoeld als technisch uitgangspunt voor andere projecten die op deze backend willen aansluiten of dezelfde opzet willen hergebruiken.

Voor de positionering van de kern-API binnen de totale architectuur blijft [docs/architecture/core-api-boundaries.md](../architecture/core-api-boundaries.md) leidend. Dit document zoomt juist in op de HTTP-laag, contracten, requestflow en integratieafspraken voor afnemende software.

## Rol Van Dit Document

| Document | Doel |
| --- | --- |
| `README.md` | instappunt: projectdoel, setup, lokale run, testflow, globale API-context |
| `docs/api/api-layer.md` | verdiepende beschrijving van de API-laag voor softwareontwikkeling en integratie |
| `docs/architecture/core-api-boundaries.md` | architecturale afbakening: wat wel en niet in de generieke kern-API hoort |

Daarmee blijft `README.md` compact genoeg voor onboarding, terwijl deze pagina de stabielere referentie vormt voor teams die clients, adapters of bovenliggende services bouwen.

## Doel Van De API-laag

De API-laag biedt een generieke HTTP-schil bovenop de interne triple- en validatielogica. De laag:

- publiceert stabiele HTTP-routes
- valideert request-invoer vroeg
- vertaalt input naar interne use-case invoer
- houdt HTTP-details weg uit repository- en opslagcode
- geeft responses terug in een uniforme contractvorm

De API-laag is nadrukkelijk niet de plek waar domeinspecifieke schermmodellen, datasets of workflow-endpoints ontstaan. De publieke contracten blijven semantisch neutraal en draaien om triples, typed values en shape-validatie.

## Plaats In De Codebase

De API-laag zit in [`src/api`](../../src/api/) en is opgesplitst per endpointfamilie:

- [`src/api/health`](../../src/api/health/) voor technische beschikbaarheid
- [`src/api/triples`](../../src/api/triples/) voor generieke triple write/read-contracten
- [`src/api/validation`](../../src/api/validation/) voor pragmatische SHACL-validatie en shape-inspectie

De opbouw van boven naar beneden is:

| Laag | Verantwoordelijkheid | Belangrijkste locatie |
| --- | --- | --- |
| HTTP API | routes, DTO's, Swagger-decorators, request mapping | `src/api/**` |
| Application / orchestratie | health-use-case en validatie-orkestratie | `src/application/services`, `src/validation/shacl` |
| Infrastructuur | SQL, database-transacties, OneDB-repositories, value-opslag | `src/infrastructure/**` |

## Modules En Routing

De rootmodule importeert drie API-modules via [`src/app.module.ts`](../../src/app.module.ts):

- `HealthModule`
- `TriplesModule`
- `ValidationApiModule`

Publieke routegroepen:

| Routegroep | Doel |
| --- | --- |
| `GET /health` | eenvoudige healthcheck van de service |
| `POST /triples` | generieke opslag van een enkele triple |
| `POST /triples/batch` | batch write, met `all-or-nothing` of `best-effort` |
| `GET /triples` | generieke query op triples via ids, semantische filters en paginatie |
| `GET /triples/:tripleId` | uitlezen van een specifieke triple |
| `GET /triples/subjects/:subjectValueListId` | expanded triples voor exact een subject |
| `GET /triples/subjects/:subjectValueListId/predicates/:predicateValueListId` | expanded triples voor exact een subject-predicate combinatie |
| `POST /validation/subjects/:subjectValueListId` | valideren tegen expliciet aangeleverde shape |
| `POST /validation/subjects/:subjectValueListId/resolved` | valideren tegen automatisch geresolveerde shapes |
| `GET /validation/subjects/:subjectValueListId/shapes` | inspecteren welke shapes op een subject van toepassing zijn |

## Requestflow

Elke request doorloopt in grote lijnen dezelfde keten:

1. Routering naar een controller in `src/api/**`.
2. DTO-validatie via de globale `ValidationPipe`.
3. Eventuele omzetting van HTTP-invoer naar interne inputmodellen in een request-mapper.
4. Orkestratie in een service.
5. Persistente reads/writes via infrastructuurservices en repositories.
6. Serialisatie naar response DTO's.
7. Uniforme foutvertaling via de globale exception filter.

Concreet betekent dat:

- controllers houden zich bezig met HTTP-gedrag en niet met SQL
- request-mappers vangen API-specifieke invoervarianten af
- services bewaken transacties, validatie en consistente read-back
- repositories en storage-services kennen het OneDB-schema

## Invoerconventies

### Triple-invoer

De triple-API ondersteunt twee invoervormen naast elkaar:

1. Legacy velden: `type` + `value`
2. RDF-gerichte invoer: `term` of `termType` + optioneel `datatype`

Voorbeeld legacy:

```json
{
  "subject": { "type": "uri", "value": "https://example.org/Patient/55" },
  "predicate": { "type": "uri", "value": "https://example.org/openEHR/value" },
  "object": { "type": "boolean", "value": true }
}
```

Voorbeeld RDF-gerichter:

```json
{
  "subject": { "term": "<https://example.org/Observation/77>" },
  "predicate": { "term": "<https://example.org/openEHR/value>" },
  "object": { "term": "\"13:45:00\"^^xsd:time" }
}
```

De API-laag normaliseert beide vormen naar een intern `TripleCreateInput`, zodat onderliggende services niet hoeven te weten welke HTTP-vorm de client gebruikte.

### Query-invoer

`GET /triples` ondersteunt drie filterstijlen:

- exacte `Triple.id`
- exacte `valueList.id` voor subject, predicate of object
- semantische filters zoals `subjectType + subjectValue`

Belangrijke regels:

- `subjectType` en `subjectValue` moeten samen worden meegegeven
- hetzelfde geldt voor `predicateType + predicateValue` en `objectType + objectValue`
- `cursor` en `offset` zijn wederzijds exclusief
- `limit` ligt tussen `1` en `1000`; zonder `limit` bevat een pagina `50` triples
- `POST /triples/subjects/search` pagineert op dezelfde manier met `cursor` en `limit` (tussen `1` en `1000`, standaard `50`); daar telt `limit` subjects, elk met al hun triples
- `includeMetadata=false` maakt collectie-reads lichter

## Responseconventies

De triple-responses gebruiken een expanded vorm. Naast ids worden subject, predicate en object teruggegeven als uitgewerkte values met:

- `valueListId`
- `dataTypeId`
- `dataType`
- `rawValue`
- optioneel `rdfTermType`
- optioneel `rdfDatatype`
- optioneel `rdfTerm`

Deze vorm is belangrijk voor bovenliggende projecten, omdat:

- ids bruikbaar zijn voor vervolgaanroepen
- `rawValue` bruikbaar is voor businesslogica
- RDF-metadata bruikbaar is voor semantische verwerking
- `includeMetadata=false` beschikbaar blijft voor lichtere leesstromen

## Schrijfgedrag Van `POST /triples`

De write-flow is functioneel:

1. API-invoer wordt gevalideerd en gemapt.
2. De service slaat subject, predicate en object op via de juiste `dt*`-tabel en `valueList`.
3. Daarna wordt de daadwerkelijke `Triples`-record geschreven.
4. Voor het geraakte subject wordt gecontroleerd of relevante shapes bestaan.
5. Als shapes bestaan, wordt de geprojecteerde subject-graph gevalideerd.
6. Bij succes wordt de nieuw geschreven triple opnieuw uitgelezen en expanded teruggegeven.

Hierdoor krijgen clients direct het definitieve opslagresultaat terug, inclusief gegenereerde ids en semantische metadata.

## Batchgedrag Van `POST /triples/batch`

De API-laag ondersteunt twee expliciete modi:

- `all-or-nothing`
- `best-effort`

Betekenis:

- `all-or-nothing`: een fout in input, opslag of validatie rolt de hele batch terug
- `best-effort`: elk item wordt afzonderlijk verwerkt en fouten worden per item gerapporteerd

Voor andere projecten is dit een belangrijk integratiepunt. Wie strikte consistentie nodig heeft kiest `all-or-nothing`; wie importstromen met gedeeltelijk succes accepteert kiest `best-effort`.

Het aantal triples per batch is alleen begrensd door de requestbodylimiet (`HTTP_BODY_LIMIT_BYTES`) en de validatielimieten. De opslag geeft waarden, valueList-regels en triples per kolom als één arrayparameter door, zodat de grens van PostgreSQL van 65.535 parameters per statement geen batchgrens is.

Batchwrites geven standaard per succesvolle invoer de expanded triple terug. Een client die alleen de transactietelling nodig heeft, kan `includeItems: false` meesturen. Daarmee worden succesvolle tripleprojecties niet opgebouwd of teruggestuurd; `total`, `succeeded` en `failed` blijven altijd beschikbaar. In `best-effort` blijven foutitems beschikbaar, zodat gedeeltelijke fouten traceerbaar zijn. Het veld is optioneel en standaard `true`, waardoor bestaande clients compatibel blijven.

## Validatie-API

De validation-routes zijn generiek en draaien niet om domeinobjecten, maar om:

- een bestaand `subjectValueListId`
- shape-definities
- een pragmatische subset van SHACL

Ondersteunde constraintfamilies in de huidige API-opzet:

- `sh:targetClass`
- `sh:path`
- `sh:class`
- `sh:nodeKind`
- `sh:datatype`
- `sh:in`
- `sh:minCount`
- `sh:maxCount`

Voor integrerende projecten betekent dit:

- shape-validatie kan expliciet worden aangeroepen
- triple writes profiteren automatisch van dezelfde validatielaag
- shape-resolutie kan uit code/config of triples komen zonder dat clients een andere route hoeven te gebruiken

## Cross-cutting Gedrag

### DTO-validatie

De applicatie gebruikt een globale `ValidationPipe` met:

- `transform: true`
- `whitelist: true`
- `forbidNonWhitelisted: true`

Gevolg voor clients:

- bekende query- en bodyvelden worden getypeerd omgezet
- onbekende velden worden geweigerd
- foutieve input wordt vroeg als `400 Bad Request` teruggegeven

### Foutafhandeling

De globale exception filter vertaalt fouten naar een uniforme payload met onder meer:

- `statusCode`
- `message`
- `method`
- `path`
- `timestamp`

Bij validatiefouten kunnen ook extra velden zoals `errors` en `appliedShapeIds` terugkomen. Een fout met een machineleesbare reden geeft die in `code` mee, eventueel met `retryable`; zo onderscheiden clients bijvoorbeeld een overschreden triplelimiet (`ValidationResourceLimit`) van een validatietimeout (`ValidationTimeout`) zonder op de meldingstekst te leunen. Voor clientsoftware is dit de aanbevolen foutvorm om op te integreren.

### Swagger En OpenAPI

De API-laag publiceert zijn contract via Swagger:

- UI: `/docs`
- JSON: `/docs/openapi.json`

Andere projecten kunnen deze OpenAPI-beschrijving gebruiken voor:

- clientgeneratie
- contracttesten
- mockservers
- documentatie in integratieportalen

## Richtlijnen Voor Hergebruik In Andere Projecten

Wanneer deze API als basis dient voor andere software, zijn dit de belangrijkste ontwerpafspraken om te behouden:

- houd de publieke routes generiek en triple-georiënteerd
- plaats domeinspecifieke interpretatie boven de kern-API, niet erin
- laat controllers alleen HTTP-contracten en mapping beheren
- centraliseer inputnormalisatie in request-mappers
- houd opslagdetails in infrastructuurservices en repositories
- gebruik dezelfde foutvorm en OpenAPI-publicatie als contract voor clients

## Aanbevolen Verhouding Tot `README.md`

De beste verhouding in deze repository is:

- `README.md` blijft de korte ingang voor nieuwe ontwikkelaars
- `docs/api/api-layer.md` wordt de inhoudelijke referentie voor clientbouwers en integraties
- `docs/architecture/core-api-boundaries.md` blijft de bron voor architecturale grenzen en scopebewaking

Praktisch betekent dit dat `README.md` hiernaar moet verwijzen, maar de endpoint- en flowbeschrijving niet volledig moet dupliceren. Zo blijft het overzicht in de README leesbaar, terwijl deze pagina stabiel genoeg is om als naslagwerk te dienen.
