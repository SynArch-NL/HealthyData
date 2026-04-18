# Triples Cursor Pagination And Batch Create

## Samenvatting

Deze wijzigingsset breidt de generieke OneDB-triples API verder uit zonder het bestaande PostgreSQL-opslagmodel te wijzigen.

Voor collectie-reads ondersteunt `GET /triples` nu naast `limit/offset` ook cursor-based pagination op oplopende `Triples.id`. De eerste pagina kan zonder cursor worden opgevraagd en retourneert, wanneer er meer resultaten zijn, een `nextCursor` voor de vervolgaanvraag. De bestaande offset-flow blijft beschikbaar, maar `cursor` en `offset` mogen niet tegelijk worden gebruikt.

Daarnaast is een generiek batch-endpoint toegevoegd via `POST /triples/batch`. Dit endpoint ondersteunt twee modi: `all-or-nothing`, waarbij de volledige batch in één transactie wordt verwerkt en volledig wordt teruggedraaid bij een fout, en `best-effort`, waarbij elk item afzonderlijk wordt verwerkt en successen en fouten per item worden gerapporteerd. Deduplicatie blijft volledig leunen op de bestaande OneDB unique constraints en hergebruik van `valueList`- en `Triples`-records.

## Opgenomen wijzigingen

- `src/api/triples/`
  - querycontract uitgebreid met `cursor` en `nextCursor`
  - request-mapper uitgebreid met expliciete parsing en validatie voor cursor-based pagination
  - mapper wijst combinatie `cursor + offset` nu deterministisch af
  - batchcontracten toegevoegd voor `POST /triples/batch`
  - controller uitgebreid met batch-endpoint en responsemapping voor batchresultaten
- `src/infrastructure/onedb-triples/`
  - filtertypes uitgebreid met cursor-support
  - repository-querypad ondersteunt nu paging via `WHERE "id" > $cursor ORDER BY "id" ASC LIMIT ...`
  - service retourneert collectiegegevens met optionele `nextCursor`
  - service ondersteunt nu transactionele batch-creatie en best-effort batchverwerking
  - readback van meerdere aangemaakte triples toegevoegd voor batchresponses
- `src/validation/mutually-exclusive-fields.validator.ts`
  - herbruikbare validator toegevoegd voor wederzijds uitsluitende velden
- `tests/`
  - mapper-, repository-, service- en API-tests uitgebreid voor cursor-pagination
  - regressietests toegevoegd voor stabiele paging over oplopende `Triples.id`
  - batchtests toegevoegd voor:
    - `all-or-nothing` rollback bij fouten
    - `best-effort` foutterugkoppeling per item
    - deduplicatie binnen een batch

## Gebruikte schema-objecten

- `Triples`
- `valueList`
- `dataTypes`
- de bestaande `dt*`-tabellen die al door de typed-value en triple-laag worden gebruikt, waaronder:
  - `dtString`
  - `dtBoolean`
  - `dtInteger`
  - `dtDateTime`
  - `dtTime`
  - `dtBinary`

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm test`
- gerichte suites voor:
  - `tests/triples.request-mapper.spec.ts`
  - `tests/onedb-triples/triple.repository.spec.ts`
  - `tests/onedb-triples/triple.service.spec.ts`
  - `tests/triples-api.e2e-spec.ts`

## Opmerkingen

- Persistente opslag blijft strikt binnen het bestaande OneDB-schema; er zijn geen nieuwe opslagtabellen, migraties of batchspecifieke persistentiestructuren toegevoegd.
- Cursor-pagination is bewust gebaseerd op oplopende `Triples.id` en niet op een semantische sortering.
- Batch-creatie gebruikt dezelfde generieke triple-writepaden als losse `POST /triples` requests en respecteert bestaande deduplicatie van `valueList`- en `Triples`-records.
- De verwachte foutlog uit `health.e2e-spec.ts` bij de negatieve health-case blijft zichtbaar in de testoutput, maar is geen falende test.
