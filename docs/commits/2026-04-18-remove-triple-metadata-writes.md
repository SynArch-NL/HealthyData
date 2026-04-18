# Remove Triple Metadata Writes

## Datum

2026-04-18

## Samenvatting

De generieke OneDB API schrijft geen interne RDF metadata-triples meer weg bij het aanmaken van triples. De write-path slaat nu alleen nog de hoofdtriple op via `Triples`, `valueList` en de bestaande `dt*`-tabellen.

## Aanleiding

We hebben de architectuurgrens aangescherpt:

- de kern-API bewaakt technische opslagconsistentie
- de kern-API dwingt geen inhoudelijke RDF-semantiek meer af via automatisch aangemaakte metadata-triples
- applicaties bovenop de API mogen zulke semantische triples zelf opslaan wanneer dat nodig is

## Belangrijkste wijzigingen

1. De write-side metadata-creatie is verwijderd uit `TripleService`.
   - `createTripleInTransaction(...)` schrijft nu alleen de hoofdtriple.
   - `persistTripleComponentMetadata(...)` is verwijderd.

2. De e2e-tests zijn aangepast aan het nieuwe contract.
   - herhaalde creates controleren nog steeds deduplicatie van hoofdtriples
   - nieuwe writes moeten nu expliciet géén `meta:rdf-term-kind` of `meta:rdf-datatype` triples toevoegen

3. De documentatie is bijgewerkt.
   - README beschrijft nu expliciet dat RDF-semantiek primair bij de applicatielaag ligt
   - Swagger-teksten claimen niet langer dat nieuwe writes automatisch metadata-triples registreren

## Gebruikte OneDB-schema-objecten

Deze wijziging blijft volledig binnen het bestaande schema:

- `Triples`
- `valueList`
- `dataTypes`
- de bestaande `dt*`-tabellen, waaronder `dtString`, `dtBoolean`, `dtDateTime` en de overige ondersteunde typed-value tabellen

Er zijn geen nieuwe tabellen of andere opslagstructuren toegevoegd.

## Functioneel effect

- `POST /triples` en `POST /triples/batch` schrijven alleen nog de triples die de caller zelf aanbiedt
- de API maakt geen interne RDF metadata-triples meer aan
- applicaties kunnen zulke triples nog steeds zelf opslaan via dezelfde generieke endpoints

## Verificatie

Uitgevoerd en groen:

- `npm run typecheck`
- `npx vitest run tests/triples-api.e2e-spec.ts tests/onedb-triples.e2e-spec.ts`
- `npm test`

## Aandachtspunt

De read-path kan RDF-semantiek nog steeds afleiden of uit bestaande metadata lezen. Deze commit verandert alleen het automatische toevoegen van metadata bij writes. Een volgende iteratie kan de resterende RDF-specifieke read/output-logica verder versimpelen als we die architectuurlijn volledig willen doortrekken.
