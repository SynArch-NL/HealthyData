# Generieke SHACL Core-validatie vanuit OneDB

## Scope

Vervang het beperkte productie-validatiepad door een gepinde RDFJS/SHACL Core
adapter. OneDB blijft de enige bron voor gegevens en regels; geen extra tabellen,
schemaregister of Scheduler-specifieke code/standaardinhoud.

## Wijzigingen

- `shacl-engine@1.1.2` in een begrensde, herbruikbare worker, compiled-shape cache
  op inhoudshash, gebundelde snapshotreads met RDF-componentsemantiek.
- Volledige eindgraph-validatie bij losse writes, atomische batches en ieder
  best-effort-item; advisory transaction lock voor concurrente API-mutaties.
- Exacte triple-transactie met apart token, optimistic subject-graph hash,
  dry-run, gezamenlijke validatie, rollback en veilige annotatie-opruiming.
- Capabilities, volledige audit, adapters voor bestaande subjectroutes en
  uitgebreide rapporten inclusief warnings, details en complete shape-inspectie.
- Syntax/unsupported-construct guards; geen SPARQL, JS, AF, imports of recursive
  shapes. Timeout/workerfalen/triplelimiet blokkeert zonder bypass.
- Documentatie en env-voorbeelden voor configuratie, beveiliging en opslaggrenzen.
- 35 Core-adaptertests plus transactie/concurrentie/indirecte effecten en bestaande
  API-regressies. Twee domeinfixtures bewijzen onafhankelijkheid van domeincode.

## Validatie

- `npm run typecheck` en `npm run build`: geslaagd.
- `npm run test:integration`: 176 tests / 24 bestanden geslaagd, met geïsoleerde
  testdatabase `onedb_schema_test_codex` op de disposable fco-smoke PostgreSQL (5433).
- Scheduler standaardinstallatie en lege installatie op fco-smoke: geslaagd.
- Volledige relevante Scheduler smoke-suite: 19 scenario's geslaagd, inclusief
  730 diensten / 1.825 persoon- en teamtoewijzingen en idempotente herhaling;
  binnen de bestaande 15-minutenlimiet. Desktop/mobiele wacht- en foutstate geslaagd.
- Geen lint-script in deze repository. Scheduler heeft eigen lint/typechecks/build.
- `npm audit`: bestaande afhankelijkheidsadvisories blijven aanwezig; geen
  ongeplande framework-majorupgrade. De engine gebruikt gepinde lodash 4.18.1.

## Grenzen en vervolg

- Geen volledige nieuwe RDF-opslag: native blank nodes/taal-tags, arbitraire
  literaltypen en oorspronkelijke genormaliseerde lexical forms blijven beperkt.
- De standaard timeouts begrenzen worker-uitvoering; database-I/O is afzonderlijk
  van deze engine-timeout. Directe SQL-writers moeten dezelfde lock respecteren.
- De oude JSON-shape/summary-subset blijft als compatibiliteitsadapter bestaan;
  zij is niet de productie-validatiebron. Geen volledige W3C-certificering geclaimd.
- Preview-migratie gebeurt na GitHub-merge via gecontroleerde dry-run en exact
  atomisch vervangen van Scheduler-owned shape-triples, zonder database-reset.
