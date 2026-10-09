# Incrementele SHACL-validatie

Status: beschikbaar achter `SHACL_INCREMENTAL_VALIDATION=true` (standaard uit).

## Waarom

Elke write valideert de volledige dataset met SHACL. Bij 147.000 triples kost één volledige validatie ongeveer 6 seconden: dataset lezen, overdragen aan de worker, opbouwen en valideren. Een kleine wijziging (één triple weg, één erbij) kost daardoor twee volledige validaties, één in de dry run en één in de commit. Toch raakt zo'n wijziging maar een handvol knopen.

## Uitgangspunt

De opgeslagen dataset conformeert vóór de write. Elke gevalideerde write en de audit houden dat zo. Een write kan dan alleen het oordeel veranderen over **focusknopen waarvan de validatie een gewijzigde triple leest**. Alleen die focusknopen hoeven opnieuw gevalideerd te worden, met alles wat hun validatie leest.

## Leespatronen (`src/validation/shacl/core-read-patterns.ts`)

`analyzeShapes` leidt uit de shape-triples af wat het valideren van een focusknoop kan lezen. Een leespatroon is een reeks padstappen (vooruit of inverse) en daarna het predicaat dat bij de bereikte knoop gelezen wordt (als subject, of bij inverse als object). Zo ontstaan de patronen:

- **Eigen triples:** een focusknoop leest altijd al zijn eigen triples. Dat dekt de targets (`sh:targetClass`, `sh:targetSubjectsOf`), `sh:closed` en de paarconstraints (`sh:equals`, `sh:disjoint`, `sh:lessThan`, `sh:lessThanOrEquals`).
- **Paden:** een property shape leest zijn pad stap voor stap. Sequenties, alternatieven, `sh:inversePath` en `sh:zeroOrOnePath` worden uitgeschreven tot stapreeksen.
- **`sh:class`:** leest het `rdf:type` van de waardeknopen.
- **Geneste shapes:** `sh:node`, `sh:property`, `sh:and`, `sh:or`, `sh:xone`, `sh:not` en `sh:qualifiedValueShape` voegen hun eigen patronen toe na de stappen die naar hun focusknoop leiden. Op een node shape is dat de focusknoop zelf, op een property shape zijn het de waardeknopen.
- **`sh:targetObjectsOf`:** leest de triples die naar de focusknoop wijzen.

`rdfs:subClassOf` hoort bij de shapes: `shacl-engine` lost subklassen op bij het compileren van de shapes.

**Niet incrementeel.** Bij paden van onbegrensde lengte (`sh:zeroOrMorePath`, `sh:oneOrMorePath`), recursieve shapes en `sh:qualifiedValueShapesDisjoint` meldt de analyse `incremental: false`. Elke write valideert dan volledig.

## Geraakte focusknopen en deelgraaf (`src/validation/shacl/core-incremental.ts`)

- **Geraakte focusknopen** (`affectedFocusNodes`). Voor elk patroon en elke gewijzigde triple die het gelezen predicaat heeft, wordt het patroon vanaf de gelezen knoop teruggelopen in de dataset na de write. De knopen waar dat eindigt, zijn de geraakte focusknopen.
  - De subjecten van alle gewijzigde triples horen er altijd bij.
  - Een naamswijziging van een knoop raakt zo alleen die knoop. Verwijzers via een `sh:class`-pad raakt ze alleen als het `rdf:type` verandert.
- **Deelgraaf** (`focusSubgraph`). Alle triples van de geraakte knopen en van elke knoop die hun patronen vooruit bereiken, plus de triples die bij inverse lezingen naar een bereikte knoop wijzen.
- **Validatie.** De worker valideert de deelgraaf tegen de bekende shapes. Per shape valideert hij alleen de targets die geraakt zijn, met alles wat daaruit volgt. Resultaten van geneste shapes noemen namelijk de waardeknoop als `focusNode`, niet de geraakte knoop.

## Wanneer toch volledig

`CoreValidationService` valideert volledig in deze gevallen:

- de shapes zijn nog niet bekend, bijvoorbeeld bij de eerste write na een herstart;
- de shapes zijn veranderd sinds ze gelezen zijn;
- de write raakt de shapes zelf.

**Herkennen van een shape-wijziging.** Een write raakt de shapes als hij een triple wijzigt met een SHACL-term als predicaat of object, een RDF-lijst (`rdf:first`/`rdf:rest`), `rdfs:subClassOf` of `owl:imports`, of een triple van een knoop die bij de shapes hoort.

**Vingerafdruk.** Of de shapes veranderd zijn, blijkt uit een vingerafdruk in de database: het aantal en het hoogste ID van de triples met zulke termen. Een volledige validatie leest de shapes opnieuw en onthoudt ze met die vingerafdruk. Ook een dry run doet dat, als de wijziging de shapes niet raakt.

## Triplelimiet

Een volledige validatie weigert een dataset boven `SHACL_MAX_DATA_TRIPLES` wanneer ze hem leest. Een incrementele validatie leest de dataset niet en telt daarom de opgeslagen triples. Een dry run telt de dataset die de wijziging zou geven. Boven de limiet volgt dezelfde 503 `ValidationResourceLimit`.

## Bewijs

`tests/validation/incremental-equivalence.spec.ts` vergelijkt in 3.000 willekeurige gevallen de incrementele validatie met de volledige. Elk geval heeft:

- één tot drie van zeventien shape-sjablonen, samen alle bovengenoemde constructies, ook genest op waardeknopen en met een subklasse;
- een geldige dataset;
- een willekeurige wijziging.

Beide manieren moeten exact dezelfde fouten geven, zowel voor de geschreven dataset als voor een geplande wijziging. Om te controleren dat de test de motor echt dekt, is elk onderdeel van de analyse en de motor afzonderlijk kapotgemaakt (elf varianten); de test faalde bij elke variant.

## Wat verandert voor afnemers

- **Fouten van elders.** Een write wordt alleen nog beoordeeld op wat hij kan raken. Een dataset met een bestaande overtreding elders, bijvoorbeeld door SQL buiten de API, blokkeert daardoor niet meer elke write. `POST /validation/dataset` blijft volledig valideren.
- **`appliedShapeIds`** van een write noemt de shapes die op de geraakte knopen van toepassing zijn.
- **Gelijk gebleven:** de routes, de foutcodes, de statehash van een transactie en het gedrag bij een shape-wijziging.

## Gemeten

Op een dataset van 147.201 triples (WebArchi-modellen), allebei als build:

| Handeling | zonder | met |
| --- | ---: | ---: |
| kleine wijziging, dry run + commit (warme shapes) | ~20 s | 0,23 s |
| batch van 7.082 triples | 9,5 s | 2,9 s |
| 7.082 triples verwijderen, dry run + commit | 16 s | 2,4 s |

De eerste write na een herstart valideert volledig om de shapes te leren kennen (8,4 s in deze meting).
