# Core API Reliability Refactor

## Samenvatting

Deze wijzigingsset voert een technische review-refactor uit op de generieke OneDB kern-API zonder functionele scope-uitbreiding en zonder het bestaande PostgreSQL-opslagmodel uit te breiden.

De focus ligt op betrouwbaarheid, onderhoudbaarheid en duidelijkere architectuurscheiding binnen dezelfde generieke triple-gebaseerde runtime.

## Opgenomen wijzigingen

- `src/common/filters/all-exceptions.filter.ts`
  - handled `HttpException` responses met `5xx` worden nu als handled warnings gelogd in plaats van als unhandled crashes
  - onverwachte exceptions blijven error-logging houden
- `src/common/errors/http-error.util.ts`
  - gedeelde helper toegevoegd voor consistente extractie van HTTP error messages en statuscodes
- `src/infrastructure/onedb-triples/triple-rdf-semantics.util.ts`
  - gedeelde RDF metadata-resolutie toegevoegd voor triple reads en subject-graph reads
- `src/infrastructure/onedb-triples/triple.service.ts`
  - duplicatie in batch error-mapping verwijderd
  - duplicatie in RDF metadata-uitlezing verwijderd
- `src/validation/shacl/onedb-subject-graph.repository.ts`
  - gebruikt nu dezelfde gedeelde RDF metadata-helper als de triple-read laag
- `src/infrastructure/onedb-triples/triple.repository.ts`
  - typing van SQL parameters voor `limit` en `offset` aangescherpt naar numerieke waarden
- `src/api/validation/validation.request-mapper.ts`
  - shape inputvalidatie aangescherpt zodat `minCount` niet groter mag zijn dan `maxCount`
- `README.md`
  - betrouwbaarheid, consistentierisico’s en runtime-grenzen explicieter vastgelegd
- `docs/architecture/core-api-boundaries.md`
  - verantwoordelijkheden van de kern-API verder aangescherpt
  - expliciet vastgelegd wat de kern-API juist niet oplost binnen het bestaande OneDB-model
- `tests/`
  - regressietests toegevoegd voor exception-logging, shape count-validatie en batch failure statuscode-behoud
  - repository-tests aangepast aan aangescherpte typing

## Gebruikte schema-objecten

Deze iteratie blijft strikt binnen dezelfde OneDB schema-objecten:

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

## Verificatie

Lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test`

## Opmerkingen

- Er zijn geen nieuwe opslagtabellen, views of projection-lagen toegevoegd.
- De kern-API blijft generiek en opslag-agnostisch in opzet; OneDB/PostgreSQL blijft alleen de concrete adapter in deze repository.
- Integriteitsborging tussen `valueList.valueId` en de relevante `dt*`-tabel blijft door het polymorfe model deels een runtime-verantwoordelijkheid van read-, service- en validatielogica.
