# Snellere writes met volledige validatie

## Samenvatting

Elke write valideert de volledige dataset met SHACL. Gemeten op een dataset van 147.201 triples (WebArchi-modellen, kopie van een gevulde testomgeving) kost één volledige validatie ongeveer 6 s:

| Stap | Tijd |
| --- | ---: |
| `CoreDatasetRepository.read` (SQL van `Triples` 0,2–0,3 s, waarden 0,2 s, termen opbouwen) | 1,0–1,4 s |
| kopie van de triples naar de worker (`postMessage`) | ~0,4 s |
| RDF-dataset opbouwen in de worker | ~0,65 s |
| `checkShapes` | ~0,3 s |
| de SHACL-validatie zelf | 3,1–3,9 s |
| `appliedShapeIds` (targets per shape) | ~0,45 s |

Drie stappen in de write-paden deden meer werk dan nodig:

1. **Een commit van `POST /triples/transaction` valideerde twee keer:**
   - eerst de beoogde eindstand in het geheugen;
   - na het schrijven nog eens de database (`assertDatabase`).

   Een commit valideert nu één keer: de dataset zoals die binnen de transactie geschreven is. Een overtreding geeft net als voorheen 400 `ValidationFailedException` en rolt de hele transactie terug. De dry run valideert ongewijzigd de beoogde eindstand in het geheugen.
2. **`mutateTriples` zocht elke te verwijderen ID op in alle triples van de dataset** (`before.some(...)` per ID), en `stateHash` zocht elke triple op in de lijst van geraakte subjecten (`includes`). Bij 7.000 verwijderingen in 147.000 triples kostte dat seconden. Beide lookups gebruiken nu een `Set`.
3. **Een all-or-nothing-batch deed voor de legacy-subjectvalidatie per nieuw subject een query (`hasBySubject`) en bouwde subjectgrafen op.** Met de core-validator worden die grafen niet gebruikt: die valideert de hele database. Met de core-validator vervalt dat werk nu; zonder core-validator blijft het legacy-pad ongewijzigd.

Daarnaast is de heap van de validatieworker instelbaar met `SHACL_WORKER_MAX_OLD_GENERATION_MB`, standaard 512 zoals voorheen. Met 512 MiB raakte de worker rond 160.000 triples vol ("Worker terminated due to reaching memory limit"), ver onder de standaard `SHACL_MAX_DATA_TRIPLES` van 250.000. `GET /validation/capabilities` meldt de heap als `limits.workerMaxOldGenerationMb`; dat is een extra veld en dus backwards compatible.

## Opgenomen wijzigingen

- `src/validation/env.schema.ts`, `.env.example`: `SHACL_WORKER_MAX_OLD_GENERATION_MB` (64–65536, standaard 512).
- `src/validation/shacl/core-validation.service.ts`: de worker gebruikt de ingestelde heap, en `capabilities()` meldt die.
- `src/infrastructure/onedb-triples/triple.service.ts`:
  - `mutateTriples`: één validatie per commit, na het schrijven; de dry run blijft gelijk; de controle van de te verwijderen ID's gebruikt een `Set`;
  - `createAllOrNothingBatch`: met de core-validator geen `hasBySubject` en geen subjectgrafen, maar direct `assertDatabase`.
- `src/validation/shacl/core-dataset.ts`: `stateHash` zoekt geraakte subjecten op in een `Set`.
- `README.md`: de heap en hoe een commit valideert.
- Tests:
  - `tests/validation/worker-heap.spec.ts` (nieuw): de standaard, een eigen waarde, een te kleine waarde en de melding in `capabilities`;
  - `tests/onedb-triples/triple.service.spec.ts`:
    - een batch met de core-validator valideert één keer zonder werk per subject;
    - een dry run valideert één keer de eindstand en schrijft niets;
    - een commit leest de dataset na het schrijven en valideert alleen die;
    - een ongeldige commit geeft `ValidationFailedException`;
    - een onbekende delete-ID geeft 409.

## Verificatie

- `npm run typecheck` en `npm run build`.
- `npx vitest run tests` tegen een tijdelijke PostgreSQL 16 (`postgres:16-alpine`): 25 testbestanden, 195 tests geslaagd, ook `core-transaction.e2e-spec.ts`.
- Vergelijking van `main` `45f1402` met deze branch, beide gebouwd (`node dist/src/main.js`) op dezelfde kopie van 147.201 triples:

  | Handeling | `main` | deze branch |
  | --- | ---: | ---: |
  | kleine wijziging (1 triple weg, 1 erbij): dry run | 7,2–9,8 s | 7,3–8,8 s |
  | kleine wijziging: commit | 13,0–18,3 s | 8,5–9,2 s |
  | batch van 7.082 triples (all-or-nothing) | 17,2 s | 9,8 s |
  | 7.082 triples verwijderen: dry run | 15,6 s | 7,9 s |
  | 7.082 triples verwijderen: commit | 22,4 s | 8,6 s |

## Indexen

Met `EXPLAIN ANALYZE` op dezelfde dataset onderzocht:

- **Het lezen van de dataset** voor de validatie is een volledige scan van `Triples` (0,2–0,3 s) plus waardelookups via primaire sleutels (0,2 s). Een index helpt daar niet.
- **De subject-zoekroute** (`predicateId = ANY … AND objectId = ANY …`, met cursor) combineert de indexen op `predicateId` en `objectId` met een BitmapAnd. Voor een model van 2.525 resources kosten alle 25 pagina's samen 8,3 ms. Met een samengestelde index op `("predicateId", "objectId", "subjectId")` is dat 4,1 ms. De winst is klein tegenover de validatie, en de index kost onderhoud bij elke insert. Daarom is hij niet toegevoegd.
- **Waardelookups op exacte waarde** gebruiken de hash-exclusion-index en de unieke index op `valueList` (< 0,1 ms).

De tijd zit dus in de validatie van de volledige dataset, niet in de database.

## Opmerkingen

- Een kleine wijziging kost op 147.000 triples nog ongeveer 8 s per stap: twee volledige validaties per wijziging, één in de dry run en één in de commit. Verdere winst vraagt incrementele validatie (alleen wat een write raakt, en wat daarvan afhangt) of een dataset die de worker tussen validaties bewaart. Dat volgt apart.
- Een commit valideert nu wat de database bevat, niet meer ook de eindstand in het geheugen. De volgorde van fouten verandert alleen als een insert zelf faalt én de eindstand ongeldig zou zijn: dan komt nu de insertfout eerst.
