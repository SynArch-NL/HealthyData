# Generic Validation And Shape Repository

## Samenvatting

Deze wijzigingsset breidt de generieke OneDB kern-API verder uit met generieke validatie- en retrievalpatronen, zonder het bestaande PostgreSQL-opslagmodel uit te breiden.

De backend ondersteunt nu expliciete validation-endpoints voor subject-graphs, expanded retrieval-routes op `subject` en `subject + predicate`, en een eerste `ShapeRepository`-abstractie die shape-definities kan combineren uit code/config en uit triples. Daarmee blijft de kernlogica opslag-agnostisch, terwijl de architectuur voorbereid is op een volgende stap waarin SHACL-shapes volledig als triples beheerd en geresolved kunnen worden.

Ondersteund in deze iteratie:

- generieke subjectvalidatie tegen een expliciet meegegeven shape-definitie
- generieke subjectvalidatie tegen geresolveerde shapes
- generieke shape-inspectie voor een subject
- expanded retrieval op `subject`
- expanded retrieval op `subject + predicate`
- triple-backed shape-uitleeslogica voor de pragmatische SHACL-subset
- `sh:nodeKind` en `sh:in` binnen dezelfde pragmatische SHACL-MVP

## Opgenomen wijzigingen

- `src/api/validation/`
  - nieuwe generieke NestJS validation-controller en DTO-contracten toegevoegd
  - publieke routes toegevoegd voor expliciete validatie, resolved validatie en shape-inspectie
- `src/api/triples/`
  - generieke expanded retrieval-routes toegevoegd voor `subject` en `subject + predicate`
  - Swagger-contracten uitgebreid voor de nieuwe retrievalpatronen
- `src/validation/`
  - validatiemodule uitgebreid zodat de validation-API onderdeel is van de kern-architectuur
  - `ShapeRepository` toegevoegd als generieke shape-abstractie boven code/config en triples
  - shape-resolutie omgezet naar repository-gebaseerde lookup
  - subject-validatieservice uitgebreid voor expliciete validatie, resolved validatie en graph-opbouw
  - pragmatische ondersteuning toegevoegd voor `sh:nodeKind` en `sh:in`
- `src/infrastructure/onedb-triples/`
  - write-validatie blijft generiek aangesloten op relevante geresolveerde shapes
- `README.md`
  - documentatie uitgebreid met generieke validation-routes, triple-backed shapes, architectuurkeuzes en een expliciet vervolgpunt voor de bekende health-log
- `tests/`
  - e2e-dekking toegevoegd voor expanded retrieval en validation-endpoints
  - unit-tests toegevoegd voor de repository-gebaseerde shape-uitleeslogica
  - bestaande SHACL-tests uitgebreid voor `sh:nodeKind` en `sh:in`

## Gebruikte schema-objecten

- `Triples`
- `valueList`
- `dataTypes`
- `dtString`
- `dtBoolean`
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
- `dtBinary`

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run test`
- `npm run build`

Gerichte dekking toegevoegd of uitgebreid voor:

- `tests/triples-api.e2e-spec.ts`
- `tests/triples-validation.e2e-spec.ts`
- `tests/validation/shacl-validation.service.spec.ts`
- `tests/validation/shape-resolution.service.spec.ts`
- `tests/validation/shape.repository.spec.ts`

## Opmerkingen

- Persistente opslag blijft strikt binnen het bestaande OneDB-schema; er zijn geen nieuwe opslagtabellen, migraties of extra metadata-tabellen toegevoegd.
- De kern-API blijft generiek: geen domeinspecifieke datasets, view-assemblers of schermmodellen.
- `ShapeRepository` abstraheert de bron van shapes, zodat validatielogica niet hoeft te weten of een shape uit code, config of triples komt.
- De triple-backed shape-uitleeslaag blijft bewust pragmatisch: geen volledige SHACL-parser, geen inferentie en geen RDF-list parser voor `sh:in`.
- De bekende negatieve health-test logt nog steeds een verwachte `503 ServiceUnavailableException` als `"Unhandled exception"` via `AllExceptionsFilter`; dit is als expliciet vervolgpunt in de hoofd-documentatie opgenomen.
