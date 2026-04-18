# Triple RDF Shared Refactor

## Samenvatting

Deze wijzigingsset centraliseert gedeelde RDF- en lexical-logica voor de generieke OneDB-triples API, volledig binnen het bestaande OneDB PostgreSQL-schema en zonder nieuwe opslagtabellen toe te voegen.

De `dateTime`-normalisatie en absolute URI-validatie lopen nu via gedeelde helpers, zodat de API-parser en de OneDB write-mapping exact hetzelfde gedrag gebruiken. Daarnaast is de RDF-datatype-registry, default-semantiek en RDF-term-rendering uit losse duplicatie gehaald en samengebracht in gedeelde modules. De grote `triple-rdf-term.ts` is daarbij opgesplitst in kleinere parser- en lexical modules met behoud van het bestaande publieke contract.

## Opgenomen wijzigingen

- `src/domain/lexical/`
  - gedeelde helpers toegevoegd voor `xsd:dateTime`-validatie, UTC-normalisatie en absolute URI-validatie
- `src/domain/rdf/`
  - centrale RDF-datatype-registry, default-semantiek en RDF-term-rendering toegevoegd
- `src/api/triples/`
  - `triple-rdf-term.ts` teruggebracht tot compatibele façade
  - parserlogica opgesplitst naar kleinere modules voor lexical parsing en RDF-term parsing
- `src/infrastructure/onedb-values/one-db-value.mapping.ts`
  - gedeelde `dateTime`- en URI-validatie geïntegreerd in het OneDB write-pad
- `src/infrastructure/onedb-triples/`
  - triple-service gebruikt nu de gedeelde RDF-semantiek en RDF-rendering
  - `rdfDatatype`-typering aangescherpt op de ondersteunde XSD-set
- `tests/`
  - mapper-, service- en value-mapping tests uitgebreid voor canonical UTC-normalisatie en gedeelde URI-validatie
  - nieuwe directe tests toegevoegd voor de gedeelde lexical- en RDF-modules

## Gebruikte schema-objecten

- `dataTypes`
- `valueList`
- `Triples`
- `dtShort`
- `dtInt`
- `dtLong`
- `dtDecimal`
- `dtInteger`
- `dtFloat`
- `dtDouble`
- `dtDate`
- `dtTime`
- `dtDateTime`
- `dtString`
- `dtBoolean`
- `dtBinary`

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm test`

## Opmerkingen

- Persistente opslag blijft strikt binnen het bestaande OneDB-schema; er zijn geen nieuwe opslagtabellen of migraties toegevoegd.
- `dtDateTime` blijft `timestamp without time zone`, dus correcte UTC-normalisatie in code blijft essentieel.
- De eerstvolgende logische stap is contract-level cross-field validatie en robuustere e2e-bootstrap voor omgevingen zonder PostgreSQL.
