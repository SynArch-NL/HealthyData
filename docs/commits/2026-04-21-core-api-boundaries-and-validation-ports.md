# Core API Boundaries And Validation Ports

## Samenvatting

Deze wijzigingsset scherpt de architectonische grens van de generieke OneDB kern-API verder aan, zonder het bestaande PostgreSQL-opslagmodel uit te breiden.

De documentatie legt nu expliciet vast welke verantwoordelijkheden wel en niet in de kern-API horen. Daarnaast gebruikt de validatielaag generieke contracten voor shape-catalogi en subject-graph toegang, zodat de orchestratie conceptueel losser komt te staan van de concrete OneDB/PostgreSQL-implementatie.

## Opgenomen wijzigingen

- `docs/architecture/`
  - nieuwe architectuurdocumentatie toegevoegd die de grenzen van de generieke kern-API expliciet vastlegt
  - helder beschreven welke verantwoordelijkheden binnen de kern vallen en welke expliciet erbuiten blijven
- `README.md`
  - hoofd-documentatie uitgebreid met verwijzing naar de architectuurgrenzen
  - generieke runtime-grenzen van de kern-API explicieter gemaakt
- `src/validation/shacl/`
  - `ShapeCatalog` contract toegevoegd voor generieke shape-resolutie
  - `SubjectGraphRepository` contract toegevoegd voor generieke subject-graph toegang en class-checks
  - nieuwe `OneDbSubjectGraphRepository` toegevoegd als concrete OneDB/PostgreSQL-adapter
  - `ShapeResolutionService` omgezet naar afhankelijkheid van het generieke shape-cataloguscontract
  - `SubjectShapeValidationService` omgezet naar afhankelijkheid van een generiek subject-graph repository-contract
- `src/validation/validation.module.ts`
  - dependency wiring uitgebreid zodat generieke contracten via NestJS tokens aan concrete adapters worden gekoppeld
- `tests/validation/`
  - unit-tests toegevoegd voor de nieuwe OneDB subject-graph adapter
  - unit-tests toegevoegd voor de contractgedreven validatie-orchestratie
  - shape-resolutietest aangepast aan het nieuwe cataloguscontract

## Gebruikte schema-objecten

- `Triples`
- `valueList`
- `dataTypes`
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

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test`

Gerichte dekking toegevoegd of uitgebreid voor:

- `tests/validation/shape-resolution.service.spec.ts`
- `tests/validation/onedb-subject-graph.repository.spec.ts`
- `tests/validation/subject-shape-validation.service.spec.ts`

## Opmerkingen

- Persistente opslag blijft strikt binnen het bestaande OneDB-schema; er zijn geen nieuwe tabellen of andere opslagstructuren toegevoegd.
- De kern-API blijft generiek: geen schermgerichte endpoints, geen view assemblers en geen domeinspecifieke runtime-use-cases.
- De validatielaag is nu explicieter opgebouwd rond generieke poorten, terwijl de concrete OneDB/PostgreSQL-uitlezing geïsoleerd blijft in een adapter.
- De bekende health-lognuance rond `AllExceptionsFilter` bestaat nog steeds en is in deze iteratie bewust niet meegenomen.
