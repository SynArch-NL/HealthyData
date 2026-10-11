# Grotere pagina's bij triple-reads

## Samenvatting

`GET /triples` en `POST /triples/subjects/search` gaven hoogstens 100 items per pagina. Een client die een grote samenhangende set leest, had daardoor veel opeenvolgende pagina's nodig. De aanleiding komt uit WebArchi (iteratie 8, meting van het openen van een view van 500 objecten): het lezen van die view kostte ongeveer twaalf opeenvolgende subject-graphpagina's van elk ongeveer 0,2 s.

Een client mag nu om pagina's van hoogstens `1000` items vragen (`TRIPLE_MAX_LIMIT`). Zonder `limit` bevat een pagina, zoals voorheen, `50` items (`TRIPLE_DEFAULT_LIMIT`). De wijziging is backwards compatible:

- elk verzoek dat eerder geldig was, geeft hetzelfde antwoord;
- alleen een `limit` tussen `101` en `1000`, die eerder `400` gaf, wordt nu uitgevoerd;
- een `limit` boven `1000` geeft `400`, zoals eerder een `limit` boven `100`.

## Opgenomen wijzigingen

- `src/infrastructure/onedb-triples/triple.types.ts`: `TRIPLE_MAX_LIMIT = 1000`, naast `TRIPLE_DEFAULT_LIMIT = 50`.
- `src/api/triples/triples.contracts.ts`: `TripleQueryDto` en `SubjectGraphSearchDto` valideren `limit` tegen `TRIPLE_MAX_LIMIT`. De OpenAPI-beschrijving noemt `TRIPLE_DEFAULT_LIMIT` als standaard en `TRIPLE_MAX_LIMIT` als maximum.
- `src/api/triples/triples.request-mapper.ts`: `resolveLimit` gebruikt dezelfde grens en noemt hem in de foutmelding. `toSubjectGraphSearchInput` controleert de limiet nu ook met `resolveLimit`, zoals `toTripleFilterInput` al deed.
  - In de productiebuild weigert de DTO een te grote limiet al. Die controle hangt af van decorator-metadata, en esbuild (tsx en Vitest) geeft die niet mee. In de tests gaf `POST /triples/subjects/search` met `limit` `1001` daardoor `200`.
  - Voor productie verandert er daarmee niets.
- `docs/api/api-layer.md`: de grens en de standaard van beide routes; bij `POST /triples/subjects/search` telt `limit` subjects.
- Tests:
  - `tests/triples.request-mapper.spec.ts`:
    - de mapper geeft zonder `limit` de standaardpagina;
    - de mapper accepteert `101` en `1000`;
    - de mappers van beide routes weigeren `0` en `1001`;
    - de DTO's van beide routes valideren dezelfde grenzen.
  - `tests/triples-api.e2e-spec.ts`: met 120 subjects geven beide routes zonder `limit` 50 items en een `nextCursor`. Met `limit` `1000` geven ze alle 120 zonder `nextCursor`, en met `1001` geven ze `400`.

## Verificatie

- `npm run typecheck` en `npm run build`.
- `npx vitest run tests` tegen een tijdelijke PostgreSQL 16 (`postgres:16-alpine`, na afloop verwijderd): 28 testbestanden, 208 tests geslaagd.
  - In de eerste run liep `tests/core-incremental-limit.e2e-spec.ts` eenmaal tegen zijn timeout van 5 s aan. Die test raakt de paginering niet.
  - In de volgende run slaagde hij in ongeveer 1 s.
- De drie nieuwe tests falen met de grens van `main` `a896b3c` (`100`) en slagen met deze wijziging.

## Opmerkingen

- `GET /triples` leest de waarden van elke triple apart, ook met `includeMetadata=false`. Een pagina van 1000 triples kost dus naar verhouding meer queries dan een subject-graphpagina, die de waarden in één keer leest zonder metadata. Dezelfde gebundelde lezing voor `GET /triples` met `includeMetadata=false` is een mogelijke vervolgstap; die valt buiten deze wijziging.
- De grens is vast, niet configureerbaar. Een client kiest zelf een pagina tussen `1` en `1000`.
