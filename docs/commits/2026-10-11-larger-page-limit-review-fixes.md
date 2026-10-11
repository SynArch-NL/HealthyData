# Grotere pagina's bij triple-reads: reviewpunten

## Samenvatting

Verwerking van de Claude-review van pull request #25 (grotere pagina's bij triple-reads). Vier van de vijf bevindingen zijn opgelost; de vijfde blijft met reden open.

## Bevindingen en oplossingen

1. **`limit: null` bij `POST /triples/subjects/search` gaf 500.** Opgelost.
   - Het probleem: class-transformer laat `null` staan en `@IsOptional` slaat de validatie dan over. `resolveLimit` behandelde alleen `undefined` als ontbrekend, waardoor `parseQueryInteger` op `null.trim()` stukliep. Voor deze wijziging gaf `dto.limit ?? TRIPLE_DEFAULT_LIMIT` de standaardpagina.
   - De oplossing: `resolveLimit` behandelt `null` als ontbrekend en geeft de standaardpagina van 50, zoals voorheen.
2. **Een limiet die geen getal of tekst is, gaf 500** waar de DTO niet draait (tsx, Vitest). Opgelost: `parseQueryInteger` weigert elke andere waarde met `400 limit must be an integer`.
3. **Een pagina van 1000 triples bij `GET /triples` kostte duizenden queries tegelijk.** Opgelost.
   - Zonder metadata leest `GET /triples` de waarden van een pagina nu in één keer (`expandTriplesWithoutMetadata`), zoals de subject-graphzoekopdracht al deed. Het antwoord blijft gelijk: `readValues` geeft dezelfde waarden en dezelfde fouten als `readValue`.
   - Met metadata breidt `TripleService` een pagina uit in delen van 100 triples (`METADATA_EXPANSION_CHUNK`). Een grote pagina zet zo nooit meer queries tegelijk in de wachtrij van de pool dan een pagina van het oude maximum.
4. **De subject-graphzoekopdracht met `includeMetadata: true`** breidde alle triples van een pagina tegelijk uit. Opgelost met dezelfde delen van 100 triples.
5. **De limietcontrole in de mapper herhaalt de DTO.** Niet opgelost in deze wijziging.
   - De oorzaak ligt dieper: onder esbuild (Vitest, tsx) ontbreekt decorator-metadata, waardoor de `ValidationPipe` geen enkele body- of query-DTO valideert.
   - Een structurele oplossing, bijvoorbeeld een Vitest-transform die decorator-metadata meegeeft, raakt alle routes en tests en valt buiten deze wijziging.
   - De controle in de mapper houdt de limiet ook zonder die metadata bewaakt en testbaar.
   - De DTO-regels voor `limit` zijn nu apart getest met `class-validator`.

## Opgenomen wijzigingen

- `src/api/triples/triples.request-mapper.ts`: `resolveLimit` en `parseQueryInteger` nemen een onbekende waarde aan. `null` geeft de standaardpagina; een waarde die geen getal of tekst is, geeft `400`.
- `src/infrastructure/onedb-triples/triple.service.ts`: `expandTriplesWithMetadata` (in delen van `METADATA_EXPANSION_CHUNK` = 100 triples), gebruikt door `findExpandedTriples` en `findExpandedSubjectGraphs`. `findExpandedTriples` gebruikt zonder metadata `expandTriplesWithoutMetadata`.
- Tests:
  - `tests/triples.request-mapper.spec.ts`:
    - `limit: null` geeft de standaardpagina;
    - `'1000'` geeft 1000;
    - `true`, `{}`, `[]`, `1.5`, `'1.5'` en `'many'` geven `BadRequestException`.
  - `tests/onedb-triples/triple.service.spec.ts`:
    - de twee tests zonder metadata verwachten nu één gebundelde `readValues` met de waarden van de pagina, zonder de lookahead-rij, in plaats van een `readValue` per waarde; de verwachte antwoorden zijn ongewijzigd;
    - een nieuwe test breidt 250 triples met metadata uit in volgorde, met hoogstens 300 openstaande waardelezingen tegelijk (3 per triple, 100 triples per deel).
  - `tests/triples-api.e2e-spec.ts`: `POST /triples/subjects/search` met `limit: null` geeft 50 subjects en een `nextCursor`.

## Verificatie

- `npm run typecheck` en `npm run build`.
- `npx vitest run tests` tegen een nieuwe tijdelijke PostgreSQL 16 (`postgres:16-alpine`, na afloop verwijderd): 28 testbestanden, 210 tests geslaagd.
- Met de oplossingen 1 en 3 teruggedraaid falen de nieuwe tests:
  - de nulltest met `Cannot read properties of null (reading 'trim')`;
  - de deeltest met 750 in plaats van 300 openstaande lezingen.

## Opmerkingen

- Buiten deze repository: WebArchi houdt een snapshot van het OpenAPI-contract bij (`maximum: 100`). Na de merge wordt die snapshot daar opnieuw gegenereerd.
