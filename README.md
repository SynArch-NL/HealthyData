# HealthyData OneDB API MVP

Dit project levert een generieke backend-API bovenop een OneDB-gebaseerd EPD-concept, met PostgreSQL als database en zonder uitbreiding van het opslagmodel buiten het bestaande OneDB-schema.

## Uitgangspunten

- `Node.js + TypeScript`
- `NestJS` met `Fastify`
- `pg` voor controleerbare SQL, zonder zware ORM
- `PostgreSQL`
- `OpenAPI/Swagger`
- Linux-vriendelijke runtime- en testkeuzes

De API blijft nadrukkelijk een service-laag:

- geen directe database-exposure
- geen extra opslagtabellen buiten het OneDB-schema
- geen domeinspecifieke dataset-endpoints in de kern-API
- triples, typed values en validatie worden in code afgehandeld
- inhoudelijke RDF-semantiek blijft primair een verantwoordelijkheid van de applicatielaag bovenop deze generieke API

## Architectuur

```text
src/
  api/                    HTTP controllers en DTO's
  application/services/   use-case services
  infrastructure/db/      PostgreSQL connectie en expliciete SQL
  infrastructure/onedb-values/
  infrastructure/onedb-triples/
  validation/             environment-validatie en pragmatische SHACL-validatie
tests/
sql/
```

## OneDB-schema

De bron van waarheid is [`sql/OneDB Postgres.sql`](./sql/OneDB%20Postgres.sql).

Gebruikte persistente schema-objecten:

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

De kern-API voegt geen opslagstructuren toe. Nieuwe logica wordt opgelost in services, mapping en validatie.

## Typed values

De typed-value laag schrijft altijd via:

1. de juiste `dt*`-tabel
2. `valueList(dataTypeId, valueId)`
3. optioneel `Triples` wanneer de waarde onderdeel is van een triple

### Mapping

| API/RDF input | `dataTypeId` | Tabel |
| --- | ---: | --- |
| `short` / `xsd:short` | `1` | `dtShort` |
| `int` / `xsd:int` | `2` | `dtInt` |
| `long` / `xsd:long` | `3` | `dtLong` |
| `decimal`, `numeric`, `xsd:decimal` | `4` | `dtDecimal` |
| `integer` / `xsd:integer` | `5` | `dtInteger` |
| `float` / `xsd:float` | `6` | `dtFloat` |
| `double` / `xsd:double` | `7` | `dtDouble` |
| `date` / `xsd:date` | `8` | `dtDate` |
| `time` / `xsd:time` | `9` | `dtTime` |
| `dateTime` / `xsd:dateTime` | `10` | `dtDateTime` |
| `string`, `uri`, `xsd:string`, `xsd:anyURI` | `11` | `dtString` |
| `boolean` / `xsd:boolean` | `12` | `dtBoolean` |
| `hexBinary` / `xsd:hexBinary` | `13` | `dtBinary` |

Belangrijke keuzes:

- `integer` routeert niet meer naar de kleinst passende integertabel; expliciete `short`, `int` en `long` bestaan nu naast `integer`.
- `decimal` en legacy `numeric` landen beide op `dtDecimal`.
- `string` en `uri` delen `dtString`; eventuele extra semantische afspraken kunnen applicaties zelf als triples modelleren.
- `dateTime` wordt naar UTC genormaliseerd voordat de waarde in `dtDateTime` wordt opgeslagen.
- `time` wordt opgeslagen zonder timezone, passend bij `time` in PostgreSQL.

## Generieke triples

De kern-API exposeert triples bewust alleen via generieke routes:

- `POST /triples`
- `GET /triples`
- `GET /triples/:tripleId`

Alle triple-opslag gebruikt uitsluitend:

- `Triples`
- `valueList`
- `dataTypes`
- bestaande `dt*`-tabellen

`subjectId`, `predicateId` en `objectId` verwijzen altijd naar `valueList.id`.

## SHACL-validatie (MVP)

De backend bevat nu een aparte validatielaag voor een pragmatische SHACL-subset. Dit is nadrukkelijk application/service-logica bovenop dezelfde generieke triple-opslag; er zijn geen extra opslagtabellen of schema-uitbreidingen toegevoegd.

Ondersteund in deze iteratie:

- `sh:targetClass`
- `sh:path`
- `sh:class`
- `sh:datatype`
- `sh:minCount`
- `sh:maxCount`

Belangrijke grenzen van deze MVP:

- het is geen volledige SHACL-engine
- shape-definities worden in deze iteratie pragmatisch als code-model behandeld
- automatische shape-resolutie uit triples is voorbereid via provider- en resolution-services, maar is een latere uitbreidingsstap
- `sh:class` werkt pragmatisch via expliciete `rdf:type`-triples; er is geen RDFS/OWL-inferentie
- validatie gebruikt dezelfde bestaande OneDB-opslag: `Triples`, `valueList`, `dataTypes` en de relevante `dt*`-tabellen

Write-path gedrag:

- `POST /triples` valideert de geprojecteerde subject-graph wanneer er relevante shapes voor het subject beschikbaar zijn
- `POST /triples/batch` valideert in `all-or-nothing` modus op de uiteindelijke transactiestand per geraakt subject
- wanneer er geen relevante shapes beschikbaar zijn, blijft de generieke triple-write gewoon toegestaan

### RDF-semantiek

De kern-API schrijft geen extra interne metadata-triples meer weg om RDF-semantiek af te dwingen. Applicaties die namespace-, prefix- of andere RDF-afspraken expliciet willen vastleggen, kunnen die triples zelf opslaan via dezelfde generieke endpoints.

Ondersteunde RDF literal-datatypes:

- `xsd:string`
- `xsd:boolean`
- `xsd:short`
- `xsd:int`
- `xsd:long`
- `xsd:integer`
- `xsd:decimal`
- `xsd:double`
- `xsd:float`
- `xsd:date`
- `xsd:time`
- `xsd:anyURI`
- `xsd:dateTime`
- `xsd:hexBinary`

## Voorbeelden

Legacy create-vorm:

```json
{
  "subject": { "type": "uri", "value": "https://example.org/Patient/55" },
  "predicate": { "type": "uri", "value": "https://example.org/openEHR/value" },
  "object": { "type": "boolean", "value": true }
}
```

Turtle-achtige create-vorm:

```json
{
  "subject": { "term": "<https://example.org/Observation/77>" },
  "predicate": { "term": "<https://example.org/openEHR/value>" },
  "object": { "term": "\"13:45:00\"^^xsd:time" }
}
```

Expanded output:

```ts
{
  tripleId: '44',
  subjectValueListId: '101',
  predicateValueListId: '102',
  objectValueListId: '103',
  subject: {
    valueListId: '101',
    dataTypeId: 11,
    dataType: 'dtString',
    rawValue: 'https://example.org/fhir/Patient/42',
    rdfTermType: 'iri',
    rdfTerm: '<https://example.org/fhir/Patient/42>'
  },
  predicate: {
    valueListId: '102',
    dataTypeId: 11,
    dataType: 'dtString',
    rawValue: 'https://example.org/openEHR/value',
    rdfTermType: 'iri',
    rdfTerm: '<https://example.org/openEHR/value>'
  },
  object: {
    valueListId: '103',
    dataTypeId: 12,
    dataType: 'dtBoolean',
    rawValue: true,
    rdfTermType: 'literal',
    rdfDatatype: 'xsd:boolean',
    rdfTerm: 'true'
  }
}
```

## Ontwikkelen

Installeren:

```bash
npm install
```

Ontwikkelserver:

```bash
npm run start:dev
```

Build:

```bash
npm run build
```

Typecheck:

```bash
npm run typecheck
```

Tests:

```bash
npm run test
```

Swagger:

- UI: `/docs`
- OpenAPI JSON: `/docs/openapi.json`

## Testbootstrap

De e2e-tests blijven Linux- en CI-vriendelijk:

- ze gebruiken alleen PostgreSQL en de schemafile uit `sql/`
- ze passen het schema idempotent toe
- ze resetten alleen de mutabele OneDB-tabellen tussen tests
- ze vertrouwen uitsluitend op `dataTypes`, `valueList`, `Triples` en de actieve `dt*`-tabellen

## Niet in scope

- domeinspecifieke EPD-endpoints in de kern-API
- schermmodellen of compositie-endpoints
- uitbreiding van het opslagmodel met extra tabellen
- zware ORM-abstrahering over OneDB heen
