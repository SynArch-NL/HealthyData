# Incrementele SHACL-validatie

## Samenvatting

Met `SHACL_INCREMENTAL_VALIDATION=true` valideert een write niet meer de volledige dataset. Hij valideert de focusknopen waarvan het oordeel door de write kan veranderen, met alles wat hun validatie leest. Standaard staat het uit, zodat bestaande afnemers niets merken. Het ontwerp staat in `docs/architecture/incrementele-validatie.md`.

Kort:

- **Leespatronen:** uit de shapes volgt wat het valideren van een focusknoop kan lezen. Dat zijn padstappen gevolgd door een gelezen predicaat: `sh:class` leest het type, geneste shapes hun eigen patronen, `sh:targetObjectsOf` de inkomende triples.
- **Geraakte focusknopen:** de subjecten van de gewijzigde triples, plus de knopen die een patroon bereikt als je het vanaf een gewijzigde triple terugloopt.
- **Deelgraaf:** hun triples en wat hun patronen bereiken. De worker valideert die tegen de bekende shapes, per shape alleen de geraakte targets, met alle resultaten die daaruit volgen.
- **Terugval naar volledig:** bij onbekende of veranderde shapes, bij een write die shapes, lijsten of `rdfs:subClassOf` raakt, en bij shapes met onbegrensde paden. Of de shapes veranderd zijn, toont een vingerafdruk in de database (aantal en hoogste ID van de shape-triples).

## Opgenomen wijzigingen

- `src/validation/shacl/core-read-patterns.ts` (nieuw): `analyzeShapes` en `isShapeChange`.
- `src/validation/shacl/core-incremental.ts` (nieuw):
  - `affectedFocusNodes`, `focusSubgraph`;
  - `plannedReader`, voor de dataset na een geplande wijziging (dry run);
  - de interface `GraphReader`.
- `src/validation/shacl/core-dataset.ts`:
  - `readByIds`, `reader(executor)` (triples per subject en per object) en `shapeFingerprint`;
  - de omzetting van rijen naar termen, met de RDF-annotaties, wordt gedeeld met `read()`, zodat gerichte en volledige reads dezelfde triples geven;
  - zonder opgeslagen annotaties slaan gerichte reads het opzoeken per triple over.
- `src/validation/shacl/core-validation.service.ts`:
  - `assertWritten` (na een write, in de transactie) en `validatePlanned` (dry run);
  - een cache van de shapes met hun vingerafdruk, gevuld door elke volledige validatie, ook door de audit;
  - `capabilities()` meldt `incrementalValidation`.
- `src/validation/shacl/core-worker-source.ts`: met focusknopen valideert de worker per shape alleen de geraakte targets.
- `src/infrastructure/onedb-triples/triple.service.ts`: de transactie, de all-or-nothing-batch en de losse create (ook best-effort-items) gebruiken `assertWritten` en `validatePlanned`.
  - Met incrementele validatie leest een transactie alleen de te verwijderen triples en de grafen van de geraakte subjecten, ook voor de statehash, en niet de hele dataset.
  - De statehash blijft dezelfde als zonder incrementele validatie.
- `src/validation/env.schema.ts`, `.env.example`, `README.md`: de nieuwe instelling.
- `docs/architecture/incrementele-validatie.md` (nieuw): het ontwerp, het bewijs en de metingen.
- Tests:
  - `tests/validation/incremental-equivalence.spec.ts` (nieuw):
    - 3.000 willekeurige gevallen, met één tot drie van zeventien shape-sjablonen (ook een subklasse), een geldige dataset en een willekeurige wijziging; de incrementele validatie (geschreven en gepland) moet exact dezelfde fouten geven als de volledige;
    - een terugval bij onbegrensde paden;
    - een naamswijziging die zich niet verspreidt.
  - `tests/core-incremental.e2e-spec.ts` (nieuw), tegen PostgreSQL:
    - de melding in `capabilities`;
    - een indirect effect: een verwijderd `rdf:type` maakt een verwijzer ongeldig;
    - een gewone wijziging zonder volledige read;
    - de terugval bij een nieuwe shape die bestaande data overtreedt;
    - het transactiecontract (409, 400 met rollback);
    - de RDF-annotaties: een literal die op een IRI lijkt, blijft bij gerichte reads een literal. De test faalt als de annotaties niet worden toegepast.
  - `tests/onedb-triples/triple.service.spec.ts`: de core-validator in de unittests is nu een echte `CoreValidationService` met een nep-dataset.

## Verificatie

- `npm run typecheck` en `npm run build`.
- `npx vitest run tests` tegen een tijdelijke PostgreSQL 16: 27 testbestanden, 204 tests geslaagd.
- **De gelijkwaardigheidstest vangt fouten in de motor.** Elf varianten met een opzettelijke fout zijn geprobeerd: in de analyse (`sh:node`, `sh:not`, `sh:or`, `sh:qualifiedValueShape`, `sh:property`, sequentie- en alternatieve paden, de eigen triples) en in de motor (inverse lezingen in de deelgraaf, de richting van het anker, de bereikte knopen). Elke variant liet de test falen.
- **De test vond zelf een fout in het eerste ontwerp.** Resultaten van geneste shapes op waardeknopen noemen de waardeknoop als `focusNode`. Achteraf filteren op geraakte knopen verloor die resultaten; daarom valideert de worker nu per shape alleen de geraakte targets.
- **Vergelijking op een kopie van 147.201 triples** (WebArchi-modellen), `main` `e2fc7be` tegen deze branch met de instelling aan, allebei als build:

  | Handeling | `main` | incrementeel |
  | --- | ---: | ---: |
  | kleine wijziging, dry run + commit (warme shapes) | 20–24 s | 0,23 s |
  | batch van 7.082 triples | 9,5 s | 2,9 s |
  | 7.082 triples verwijderen, dry run + commit | 16 s | 2,4 s |

  De eerste write na de start valideert volledig om de shapes te leren kennen (8,4 s).

## Opmerkingen

- **Aanname:** incrementele validatie gaat ervan uit dat de opgeslagen dataset conformeert. SQL-writes buiten de API kunnen dat breken. Een write wordt dan alleen beoordeeld op wat hij raakt; `POST /validation/dataset` blijft volledig valideren.
- **`appliedShapeIds`** van een incrementeel gevalideerde write noemt de shapes die op de geraakte knopen van toepassing zijn.
- **Meerdere instanties:** draaien er meerdere HealthyData-instanties op één database, dan merkt elke instantie een shape-wijziging van een andere aan de vingerafdruk.
