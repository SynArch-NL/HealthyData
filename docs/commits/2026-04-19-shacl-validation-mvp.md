# SHACL Validation MVP

## Samenvatting

Deze wijzigingsset voegt een aparte generieke validatielaag toe bovenop de bestaande OneDB-triple-opslag, zonder het PostgreSQL-opslagmodel uit te breiden.

De backend ondersteunt nu een pragmatische SHACL-subset voor validatie van subject-graphs. De MVP richt zich bewust op een beperkt en uitbreidbaar code-model voor shape-definities, in plaats van op een volledige SHACL-parser of extra persistente metadata-structuren. Wanneer voor een subject relevante shapes beschikbaar zijn, wordt de geprojecteerde graph tijdens writes gevalideerd. Als er geen shapes beschikbaar zijn, blijft de generieke triple-write toegestaan.

Ondersteund in deze iteratie:

- `sh:targetClass`
- `sh:path`
- `sh:class`
- `sh:datatype`
- `sh:minCount`
- `sh:maxCount`

## Opgenomen wijzigingen

- `src/validation/`
  - nieuwe `ValidationModule` toegevoegd voor SHACL-gerelateerde application/service-logica
  - pragmatische `ShapeDefinition`- en validatietypes toegevoegd
  - `ValidationService` toegevoegd voor expliciete validatie van een subject-graph tegen een shape-definitie
  - `ShapeResolutionService` toegevoegd om relevante shapes te vinden op basis van `rdf:type` en `sh:targetClass`
  - `SubjectShapeValidationService` toegevoegd als integratielaag tussen OneDB-triples en SHACL-validatie
  - provider-interface toegevoegd zodat shape-definities later ook uit triples kunnen worden gematerialiseerd
  - gestructureerde `ValidationFailedException` toegevoegd voor API-foutteruggave
- `src/infrastructure/onedb-triples/`
  - `TripleService` valideert nu writes tegen relevante SHACL-shapes wanneer die beschikbaar zijn
  - `all-or-nothing` batchverwerking valideert op de uiteindelijke transactiestand per geraakt subject
  - triples module importeert nu expliciet de validatiemodule
- `src/infrastructure/onedb-values/`
  - readpad transaction-aware gemaakt zodat validatie ook ongecommitte subject-graphs binnen dezelfde transactie kan beoordelen
- `src/common/filters/all-exceptions.filter.ts`
  - API-fouten kunnen nu naast `message` ook gestructureerde `errors` en `appliedShapeIds` teruggeven
- `src/api/triples/`
  - Swagger-teksten bijgewerkt voor SHACL-validatie op create- en batchwrites
- `README.md`
  - documentatie toegevoegd over de pragmatische SHACL-subset, de architectuurgrenzen en het write-path gedrag
- `tests/`
  - unit-tests toegevoegd voor shape-validatie en shape-resolutie
  - e2e-tests toegevoegd voor SHACL-validatie op `/triples` en `/triples/batch`
  - bestaande `TripleService`-tests bijgewerkt voor de nieuwe validatie-afhankelijkheid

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

Gerichte dekking toegevoegd voor:

- `tests/validation/shacl-validation.service.spec.ts`
- `tests/validation/shape-resolution.service.spec.ts`
- `tests/triples-validation.e2e-spec.ts`

## Opmerkingen

- Persistente opslag blijft strikt binnen het bestaande OneDB-schema; er zijn geen nieuwe opslagtabellen, migraties of extra metadata-tabellen toegevoegd.
- Dit is bewust een pragmatische SHACL-MVP en geen volledige SHACL-engine.
- `sh:class` werkt in deze iteratie op expliciete `rdf:type`-triples; er is geen RDFS/OWL-inferentie.
- De architectuur is voorbereid op een latere `ShapeDefinitionProvider` die shape-definities dynamisch uit triples leest, maar automatische triple-backed shape-resolutie is nog geen actieve runtimefunctie.
- De verwachte foutlog uit `health.e2e-spec.ts` bij de negatieve health-case blijft zichtbaar in de testoutput, maar is geen falende test.
