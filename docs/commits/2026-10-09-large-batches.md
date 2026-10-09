# Grote batches en ID-lijsten

## Samenvatting

Een `POST /triples/batch` met meer dan 21.845 triples faalde met `500 Database query failed`. PostgreSQL logde daarbij `bind message has 13334 parameter formats but 0 parameters`.

Oorzaak: de opslag zette elke rij van een bulk-insert als eigen placeholders in één SQL-statement (`VALUES ($1, $2, $3), ($4, $5, $6), …`). Het PostgreSQL-protocol telt de parameters van één statement in 16 bits en neemt er hoogstens 65.535. Daardoor golden drie grenzen per batch:

- `Triples`: 3 parameters per triple, dus hoogstens 21.845 triples;
- `valueList`: 2 parameters per waarde, dus hoogstens 32.767 nieuwe waarden van één datatype;
- de `dt*`-tabellen: 1 parameter per waarde, dus hoogstens 65.535 nieuwe waarden per tabel.

Het boven 65.535 uitkomende aantal loopt in het protocol over (78.870 werd 13.334), waardoor de fout niets over de oorzaak zegt. Hetzelfde patroon zat in de opzoekingen met `IN ($1, $2, …)`. Zo faalde bijvoorbeeld het verwijderen of opzoeken van meer dan 65.535 triple-ID's.

Elke lijst gaat nu als één arrayparameter mee:

- de inserts lezen hun rijen uit `unnest($1::…[], …) WITH ORDINALITY` en voegen ze in invoervolgorde toe;
- de opzoekingen gebruiken `= ANY($1::bigint[])`.

Het aantal parameters hangt daardoor niet meer af van het aantal rijen. Het gedrag blijft verder gelijk: dezelfde upserts, dezelfde conflictafhandeling, dezelfde volgorde van de nieuwe ID's en dezelfde resultaten. De wijziging is dus backwards compatible voor alle afnemers.

## Opgenomen wijzigingen

- `src/infrastructure/onedb-triples/triple.repository.ts`
  - `insertTriples`: drie arrayparameters (`subjectId`, `predicateId`, `objectId`) via `unnest … WITH ORDINALITY`;
  - `findByIds`, `findBySubjects`, de filters van `findByFilters` en de patronen van `findSubjectIdsMatchingPatterns`: `= ANY(…::bigint[])`.
- `src/infrastructure/onedb-values/one-db-value.repository.ts`
  - `insertTypedValues`: de insert leest de waarden uit dezelfde getypeerde array als de bestaande opzoeking;
  - `insertValueLists`: één datatype-parameter en één array met waarde-ID's;
  - `findValueListsByIds` en `findStoredValuesByIds`: `= ANY(…::bigint[])`.
- `src/infrastructure/onedb-triples/triple-rdf-semantics.util.ts`, `src/validation/shacl/onedb-subject-graph.repository.ts` en `src/validation/shacl/shape.repository.ts`: dezelfde omzetting van `IN`-lijsten.
- `docs/api/api-layer.md`: het aantal triples per batch is alleen begrensd door de requestbodylimiet en de validatielimieten.
- Tests:
  - `tests/onedb-triples/triple.repository.spec.ts`, `tests/validation/onedb-subject-graph.repository.spec.ts` en `tests/validation/shape.repository.spec.ts` volgen de nieuwe SQL en parameters;
  - een nieuwe unittest voegt 30.000 triples in met precies drie parameters;
  - `tests/triples-api.e2e-spec.ts` gebruikt de adapter van productie (`createHttpAdapter`, 8 MiB) in plaats van de standaardlimiet van Fastify (1 MiB). Een nieuwe test schrijft daarmee 33.000 triples met eigen subjecten en objecten in één `all-or-nothing`-batch: 66.001 nieuwe IRI's en 99.000 triplekolommen. Daarna leest hij de laatste triple terug.
  - `tests/onedb-triples.e2e-spec.ts`: een nieuwe test zoekt 70.000 triple-ID's en subject-ID's op.

## Verificatie

- `npm run typecheck` en `npm run build`.
- `npx vitest run tests` tegen een tijdelijke PostgreSQL 16 (`postgres:16-alpine`, na afloop verwijderd): 24 testbestanden, 187 tests geslaagd.
- De twee nieuwe integratietests falen met de broncode van `main` `993c2da`:
  - de batch met `500`;
  - de opzoeking met de parameterfout.
- Ze slagen met deze wijziging; de batch van 33.000 triples duurt ongeveer 28 s.
- De aanleiding komt uit WebArchi (iteratie 4, werkset 10, opslagmetingen). De import van een model van ongeveer 26.000 triples faalde daar in één `all-or-nothing`-batch.

## Opmerkingen

- De duur van een grote batch wordt nu bepaald door andere stappen, niet meer door de SQL-grens. Een voorbeeld is de controle per nieuw subject of het al triples heeft (`hasBySubject`, één query per subject). Dat valt buiten deze wijziging.
- De requestbodylimiet (`HTTP_BODY_LIMIT_BYTES`) en de validatielimieten (`SHACL_MAX_DATA_TRIPLES`, `SHACL_MUTATION_TIMEOUT_MS`) blijven de grenzen voor de omvang van één write.
