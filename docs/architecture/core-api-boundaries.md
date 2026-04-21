# Kern-API Boundaries

Deze iteratie scherpt expliciet af wat de generieke OneDB kern-API wel en niet hoort te doen. De kern blijft een opslag-agnostische service-laag bovenop een triples-georiënteerd model. De concrete implementatie in deze repository gebruikt PostgreSQL en het bestaande OneDB-schema, maar de API-concepten zelf horen niet vast te zitten aan precies die runtime.

## Gebruikte OneDB schema-objecten

Persistente opslag in deze repository blijft strikt beperkt tot de bestaande OneDB-tabellen:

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

Er worden in deze iteratie geen nieuwe opslagtabellen, materialized views of domeinspecifieke opslagstructuren toegevoegd.

## Verantwoordelijkheden van de kern-API

De volgende verantwoordelijkheden horen expliciet in de generieke kern-API thuis:

1. Generieke HTTP-contracten aanbieden voor triples en generieke validatie.
2. RDF-achtige termen mappen naar opslag in `valueList` plus de relevante `dt*`-tabel.
3. Triple writes en reads uitvoeren via `Triples`, zonder domeinmodellen hard te coderen.
4. Generieke query-, filter- en paginatiepatronen aanbieden boven triples.
5. Shape-achtige validatie uitvoeren op basis van generieke triples en generieke shape-definities.
6. Shapes kunnen resolven uit verschillende bronnen, zolang de validatielaag alleen een generiek cataloguscontract kent.
7. Subject-graphs en class-checks leveren via repository-achtige contracten, zodat validatie-orchestratie geen directe SQL hoeft te bevatten.
8. Transactiegrenzen bewaken voor samengestelde writes over `dt*`, `valueList` en `Triples`.
9. Read-time integriteitschecks uitvoeren wanneer `valueList`- of `Triples`-referenties niet meer consistent naar de bestaande OneDB-tabellen wijzen.
10. Fouten en logging generiek vertalen zonder HTTP-observability te laten lekken als opslagdetails.
11. OpenAPI/Swagger-contracten publiceren voor de generieke endpoints.
12. Persistente keuzes afbakenen tot het bestaande OneDB-schema en semantische interpretatie verder boven de kern laten plaatsvinden.

## Wat expliciet buiten de kern-API valt

De volgende verantwoordelijkheden vallen expliciet buiten deze generieke kern-API:

1. Schermgerichte endpoints of UI-geoptimaliseerde payloads.
2. View assemblers, read models of schermcomposities.
3. Domeinspecifieke runtime-use-cases zoals patientjourneys, intakeflows of EPD-schermen.
4. Aparte endpointfamilies voor `specification`, `mapping`, `dataset` of andere inhoudelijk geduide triple-verzamelingen.
5. Dwingende domeintyping in generieke predicates; contextuele typing hoort in SHACL of shape-achtige validatie.
6. Volledige SHACL-, RDFS- of OWL-inferentie-engines.
7. Workflow- of procesorkestratie boven meerdere schermen, gebruikersrollen of use-case-specifieke transacties.
8. Nieuwe persistente hulplagen zoals metadata-tabellen, projection-tabellen of cache-tabellen.

## Runtime-grenzen

De codebase hanteert in deze iteratie de volgende grensvlakken:

- Controllers blijven generiek en spreken alleen in termen van triples, shapes en validatie.
- Validatie- en resolutieservices spreken tegen generieke contracten zoals `ShapeCatalog` en `SubjectGraphRepository`.
- OneDB/PostgreSQL-specifieke SQL blijft in concrete adapters en repositories.
- Gedeelde RDF metadata-uitlezing voor reads hoort in een herbruikbare infrastructuurhelper, niet gedupliceerd in meerdere services of repositories.
- De API-logica mag weten dat zij met triples en typed values werkt, maar hoeft niet te weten dat alleen PostgreSQL mogelijk is.

## Concreet toegevoegde contracten

Om deze grens in runtime-code zichtbaarder te maken, gebruikt de validatielaag nu expliciete contracten:

- `ShapeCatalog`
  - levert shape-definities aan de shape-resolutielaag
  - kan door code/config, triple-backed opslag of een andere bron worden ingevuld
- `SubjectGraphRepository`
  - levert subject-graphs en generieke class-checks aan de validatie-orchestratie
  - schermt de OneDB/PostgreSQL-uitleesdetails af van de kernvalidatielogica

De concrete implementaties in deze repository lezen nog steeds uitsluitend uit `Triples`, `valueList`, `dataTypes` en de bestaande `dt*`-tabellen.

## Wat de kern-API nadrukkelijk niet oplost

De generieke kern-API repareert het polymorfe opslagmodel niet met nieuwe opslagstructuren. Daardoor geldt expliciet:

- er worden geen extra tabellen toegevoegd om `valueList.valueId` alsnog relationeel te normaliseren
- integriteitsborging tussen `valueList` en de relevante `dt*`-tabel blijft daarom deels een runtime-verantwoordelijkheid van de read- en validatielaag
- use-case-specifieke herstelacties, cleanup-jobs of domeinspecifieke consistentieregels vallen buiten deze kernlaag
