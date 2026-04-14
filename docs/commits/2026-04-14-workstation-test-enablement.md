# Workstation Test Enablement

## Samenvatting

Deze wijzigingsset maakt de repository lokaal volledig testbaar op dit werkstation en corrigeert een paar problemen die tijdens het uitvoeren van de build-, test- en runtime-checks naar voren kwamen.

## Opgenomen wijzigingen

- `CONTRIBUTING.md`
  - Repository-afspraak toegevoegd dat elke commit een eigen Markdown-samenvatting onder `docs/commits/` krijgt.
- `package.json`
  - `start` en `start:prod` wijzen nu naar `dist/src/main.js`, zodat de runtime-scripts overeenkomen met de daadwerkelijke TypeScript build-output.
- `src/common/logging/log-levels.ts`
  - Striktere typering toegevoegd voor loglevels, zodat `typecheck` en `build` slagen onder `strict` TypeScript.
- `src/api/health/health.controller.ts`
  - Expliciete `@Inject(HealthService)` toegevoegd voor stabielere dependency injection in de Vitest/Nest testomgeving.
- `src/application/services/health.service.ts`
  - Expliciete `@Inject(DatabaseService)` toegevoegd voor stabielere dependency injection in de Vitest/Nest testomgeving.
- `vitest.config.ts`
  - `tests/setup.ts` uitgesloten als testsuite, zodat Vitest het setup-bestand niet ten onrechte als testbestand uitvoert.
- `.gitignore`
  - Tijdelijke health-check logbestanden worden nu genegeerd via `.tmp-health-*.log`.
- `package-lock.json`
  - Lockfile toegevoegd na lokale dependency-installatie met `npm install`.

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`
- runtime health-check via `GET /health`

## Opmerkingen

- De lokale `.env` is bewust niet opgenomen in Git en staat al in `.gitignore`.
- De tijdelijke health-check logbestanden zijn nu ook genegeerd, zodat ze niet meer in de werkboom verschijnen.
