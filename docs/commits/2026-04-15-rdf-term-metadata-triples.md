# RDF Term Metadata Triples

## Samenvatting

Deze wijzigingsset zorgt ervoor dat de API RDF-termsoort en literal-datatype persistent vastlegt binnen het bestaande OneDB PostgreSQL-schema, zonder nieuwe opslagtabellen toe te voegen.

Naast de hoofdtriple registreert de backend nu aanvullende metadata-triples in `Triples`, zodat `iri` versus `literal` en expliciete datatypes zoals `xsd:anyURI` of `xsd:dateTime` ook na opslag onderscheidbaar blijven.

## Opgenomen wijzigingen

- `src/api/triples/`
  - RDF-native invoer verder uitgewerkt via Turtle-achtige `term` parsing en gestructureerde RDF input
  - responsecontract uitgebreid met `rdfTermType`, optioneel `rdfDatatype` en `rdfTerm`
- `src/infrastructure/onedb-triples/`
  - triple-types uitgebreid met expliciete RDF-semantiek
  - service schrijft nu aanvullende metadata-triples voor term-kind en datatype
  - helper toegevoegd voor vaste metadata-predicaten en component-URI-conventies
- `src/infrastructure/onedb-values/`
  - bestaande typed-value infrastructuur blijft leidend voor opslag in `valueList` en `dt*`
  - `dtDateTime` blijft ondersteund voor expliciete `xsd:dateTime` literals
- `tests/`
  - unit- en e2e-tests uitgebreid voor metadata-triples, RDF-term round-tripping en API-responses
- `README.md`
  - documentatie bijgewerkt voor de metadata-triple conventie binnen het bestaande OneDB-schema

## Gebruikte schema-objecten

- `Triples`
- `valueList`
- `dataTypes`
- `dtTinyInt`
- `dtSmallInt`
- `dtInt`
- `dtBigInt`
- `dtNumeric`
- `dtDateTime`
- `dtChar`
- `dtVarChar`
- `dtNChar`
- `dtNVarChar`
- `dtNVarCharMax`
- `dtBit`

## Metadata-Conventie

Voor nieuwe writes registreert de API extra triples bovenop de hoofdtriple:

- component-URI -> `urn:healthydata:onedb:meta:rdf-term-kind` -> `urn:healthydata:onedb:meta:rdf-term-kind:iri|literal`
- component-URI -> `urn:healthydata:onedb:meta:rdf-datatype` -> datatype-IRI zoals `http://www.w3.org/2001/XMLSchema#dateTime`

Ook deze metadata wordt uitsluitend opgeslagen via `Triples`, `valueList`, `dataTypes` en bestaande `dt*` tabellen.

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Opmerkingen

- De persistente opslag blijft strikt binnen het bestaande OneDB PostgreSQL-schema.
- De oplossing blijft Linux-compatibel: Node.js, TypeScript, NestJS, Fastify en PostgreSQL zonder zware ORM.
- Oudere triples zonder deze metadata blijven leesbaar; de read-laag gebruikt daar een beperkte fallback-inferentie.
