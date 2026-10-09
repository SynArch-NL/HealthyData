# Grote waarden en foutcodes

## Samenvatting

Deze wijziging bevat twee generieke verbeteringen voor alle afnemers.

**Grote waarden.** Teksten en binaire waarden die opgeslagen groter zijn dan ongeveer 2,7 KB werden met `500 Database query failed` geweigerd. Oorzaak:

- elke `dt*`-tabel had een `UNIQUE ("value")`-constraint;
- PostgreSQL begrenst een btree-indexregel op 2704 bytes (`index row size … exceeds btree version 4 maximum 2704`).

Gemeten op `main` `e4bbfa1`:

- willekeurige tekst van 2700 bytes en binaire data van 3000 bytes werden geweigerd;
- 100.000 tekens lopende tekst ook;
- daarmee waren afbeeldingen en lange documentatie niet op te slaan.

De variabele-lengtetabellen (`dtDecimal`, `dtInteger`, `dtString`, `dtBinary`) houden hun waarden nu uniek met een exclusion-constraint over een hash-index (`ex_<tabel>_value`):

- een hash-index bewaart alleen een hashcode en vergelijkt de waarden zelf;
- uniciteit blijft dus exact, zonder botsingsrisico en zonder groottegrens;
- tabellen met waarden van een vaste grootte houden hun btree-constraint.

**Foutcodes.** Een 503 van de validatie (`ValidationEngineFailure`, `ValidationTimeout`, `ValidationResourceLimit`) gaf alleen een meldingstekst terug, omdat de exception filter de `code` wegliet. Het foutantwoord bevat nu `code` en `retryable` wanneer de exception die heeft. Dat is backwards compatible: het zijn alleen extra velden.

## Opgenomen wijzigingen

- `sql/OneDB Postgres.sql`
  - btree-constraints alleen nog voor `dtShort`, `dtInt`, `dtLong`, `dtFloat`, `dtDouble`, `dtDate`, `dtTime`, `dtDateTime` en `dtBoolean`;
  - `EXCLUDE USING hash ("value" WITH =)` voor de vier variabele-lengtetabellen;
  - bestaande databases worden bij de idempotente schematoepassing omgezet. Eerst komt de exclusion-constraint, die de opgeslagen waarden op uniciteit controleert, daarna verdwijnt de oude btree-constraint, in één transactie. De gegevens blijven behouden.
- `src/infrastructure/onedb-values/one-db-value.repository.ts`
  - `insertTypedValues` schrijft met `ON CONFLICT DO NOTHING`. Een conflict target is niet mogelijk met exclusion-constraints, en een bestaande waarde blijft zo onaangeroerd.
  - Een tweede statement zoekt de ID's op via `unnest(…) WITH ORDINALITY`. Dat statement ziet nieuwe en bestaande waarden, en de ID's komen gegarandeerd in de volgorde van de invoer, waar de opslagservice op rekent.
  - `insertTypedValue` gebruikt dezelfde weg.
- `src/infrastructure/onedb-values/value-storage.service.ts`
  - de terugval op een unique violation voor getypeerde waarden is vervallen, omdat de repository bestaande waarden zelf hergebruikt;
  - de terugval voor `valueList` blijft.
- `src/common/filters/all-exceptions.filter.ts`: geeft `code` (tekst) en `retryable` (boolean) door uit de exception-respons.
- `README.md` en `docs/api/api-layer.md`: de uniciteit per tabel, het vervallen van de grens van 2704 bytes en de nieuwe foutvelden.
- `sql/OneDB Deduplicate Existing Values.sql`: commentaar noemt ook de exclusion-constraints.

## Verificatie

- `npm run typecheck` en `npm run build`.
- `npx vitest run` tegen een tijdelijke PostgreSQL 16 (`postgres:16-alpine`): 24 testbestanden, 184 tests geslaagd. Nieuw:
  - tekst van 100.000 en binaire data van 32.768 bytes worden opgeslagen, hergebruikt en exact teruggelezen;
  - via `POST /triples/batch` worden een literal van 50.000 tekens en een `xsd:hexBinary` van 30.000 bytes opgeslagen en via `GET /triples` teruggegeven;
  - een batch met nieuwe, bestaande en herhaalde waarden geeft de ID's in invoervolgorde;
  - de constraints per tabel kloppen;
  - een database met de oude btree-constraint wordt omgezet met behoud van zijn waarden;
  - de exception filter geeft `code` en `retryable` door, en voegt niets toe zonder code.
- Handmatig met `psql`:
  - een database met het schema van `main` en bestaande waarden is met het nieuwe schema omgezet, en het nieuwe schema is daarna nogmaals toegepast;
  - de waarden bleven behouden, een dubbele waarde werd niet opnieuw opgeslagen, en een waarde van 64.000 tekens werd opgeslagen.
- De aanleiding en de metingen komen uit WebArchi (iteratie 4, werkset 5): de opslag van modellen met afbeeldingen en lange documentatie.

## Opmerkingen

- Een hash-index ondersteunt alleen gelijkheid. De opslag zoekt waarden uitsluitend op gelijkheid op, dus er is geen route die een bereik over tekst of binaire waarden nodig heeft.
- De requestbodylimiet (`HTTP_BODY_LIMIT_BYTES`) blijft de grens voor de grootte van één write.
