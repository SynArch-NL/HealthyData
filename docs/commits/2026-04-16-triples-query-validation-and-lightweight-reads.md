# Triples Query Validation And Lightweight Reads

## Samenvatting

Deze wijzigingsset werkt de generieke OneDB-triples API verder uit zonder het bestaande PostgreSQL-opslagmodel uit te breiden.

De querylaag valideert semantische filterparen nu al op DTO-niveau, zodat onvolledige combinaties zoals `subjectType` zonder `subjectValue` eerder en consistenter worden afgewezen. Daarnaast is de OneDB e2e-bootstrap robuuster gemaakt voor omgevingen zonder PostgreSQL, zodat integratiesuites zichzelf netjes kunnen overslaan in plaats van hard te falen op setup- en teardown-stappen.

Tegelijk is de read-laag uitgebreid met een optionele `includeMetadata=false` modus voor `GET /triples`, zodat collectie-reads lichter kunnen blijven wanneer RDF-term metadata niet nodig is. De tests dekken nu ook expliciet metadata-invarianten af: herhaalde writes mogen geen extra metadata-triples opbouwen naast de reeds gededupliceerde hoofdtriple.

## Opgenomen wijzigingen

- `src/api/triples/`
  - `TripleQueryDto` uitgebreid met contract-level pair-validatie voor semantische filters
  - optionele `includeMetadata` queryflag toegevoegd aan het publieke contract
  - controllerbeschrijving bijgewerkt voor lichte collectie-reads
  - request-mapper defensief gemaakt voor boolean-querystrings zoals `includeMetadata=false`
- `src/validation/optional-field-pair.validator.ts`
  - herbruikbare validator toegevoegd voor optionele veldparen
- `src/infrastructure/onedb-triples/`
  - filterinput uitgebreid met `includeMetadata`
  - query-readpad kan nu metadata-expansie overslaan voor lichtere responsen
- `tests/onedb-test-db.ts`
  - readiness-helper toegevoegd voor nette e2e skip-beslissingen bij ontbrekende PostgreSQL-bootstrap
- `tests/`
  - e2e-suites gehard met readiness guards en veilige teardown
  - API- en service-tests uitgebreid voor `includeMetadata=false`
  - invariant-tests toegevoegd die afdwingen dat herhaalde triple-writes geen extra RDF metadata-triples introduceren
  - helper-spec toegevoegd voor het bootstrap-readiness pad

## Gebruikte schema-objecten

- `dataTypes`
- `valueList`
- `Triples`
- `dtString`
- `dtBoolean`
- `dtDateTime`
- de overige actieve `dt*`-tabellen die al door de typed-value en triples infrastructuur gebruikt worden

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm test`
- gerichte suites voor:
  - `tests/triples-api.e2e-spec.ts`
  - `tests/onedb-triples.e2e-spec.ts`
  - `tests/onedb-triples/triple.service.spec.ts`
  - `tests/triples.request-mapper.spec.ts`
  - `tests/onedb-test-db.spec.ts`

## Opmerkingen

- Persistente opslag blijft strikt binnen het bestaande OneDB-schema; er zijn geen nieuwe opslagtabellen of migraties toegevoegd.
- `includeMetadata=false` geldt nu alleen voor collectie-reads via `GET /triples`; reads op één triple blijven volledig geëxpandeerd.
- De verwachte foutlog uit `health.e2e-spec.ts` bij de negatieve health-case blijft zichtbaar in de testoutput, maar is geen falende test.
- De volgende logische stap is cursor-pagination naast `limit/offset`, gevolgd door batch-creatie voor triples.
