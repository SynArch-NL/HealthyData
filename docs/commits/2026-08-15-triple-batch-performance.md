# Triple Batch Performance

## Samenvatting

Deze wijziging versnelt de generieke `POST /triples/batch` write-route zonder domeinspecifieke endpoints, opslag of terminologie toe te voegen. Clients kunnen succesvolle tripleprojecties optioneel overslaan wanneer zij alleen de transactie-uitkomst nodig hebben.

## Opgenomen wijzigingen

- `src/api/triples/` en `docs/api/api-layer.md`
  - optionele, backwards-compatible `includeItems` responseprojectie voor batchwrites gedocumenteerd en via OpenAPI aangeboden
  - standaardgedrag blijft succesvolle expanded triples teruggeven
  - bij `includeItems: false` blijven tellingen en best-effort foutitems beschikbaar
- `src/infrastructure/onedb-triples/` en `src/validation/shacl/`
  - batch-lokale value-hergebruik vermindert herhaalde opslaglookups
  - nieuwe subjects worden voor de triple-write vastgesteld, zodat de finale batchgraph direct generiek kan worden gevalideerd
  - compacte responses slaan de kostbare succesvolle readback over in beide batchmodi
- `scripts/triple-batch-performance.ts`
  - reproduceerbare generieke smoke voor 50 en 500 triples, met vijf warme runs en p95-grenzen
- `tests/`
  - regressiedekking voor standaard- en compacte responses, value-hergebruik, subjectstatus, opslagbehoud en requestmapping
- `.gitignore`
  - tijdelijke lokale log- en JSON-artefacten worden niet meer als wijzigingen aangeboden

## Verificatie

Geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test` - 126 tests
- `HEALTHYDATA_API_BASE_URL=http://127.0.0.1:3001 npm run smoke:triple-batch-performance`
  - 50 triples: p95 165,5 ms, grens 1.000 ms
  - 500 triples: p95 1.276,5 ms, grens 5.000 ms

## Opmerkingen

- Er zijn geen nieuwe tabellen, views, cachelagen of Scheduler-specifieke contracten toegevoegd.
- Atomische batchsemantiek, SHACL-validatie en de standaardresponse voor bestaande clients blijven behouden.
