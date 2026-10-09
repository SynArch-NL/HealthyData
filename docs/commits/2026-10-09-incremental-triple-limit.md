# Triplelimiet bij incrementele validatie

## Samenvatting

Een volledige validatie weigert een dataset boven `SHACL_MAX_DATA_TRIPLES` wanneer ze de dataset leest (`ValidationResourceLimit`, 503). Een incrementele validatie (`SHACL_INCREMENTAL_VALIDATION=true`, pull request #23) leest de dataset niet, waardoor de limiet bij writes niet meer gold. Een incrementele validatie telt nu de opgeslagen triples (`SELECT count(*)`). Een dry run telt de dataset die de wijziging zou geven. Boven de limiet volgt dezelfde 503 als bij een volledige validatie.

## Opgenomen wijzigingen

- `src/validation/shacl/core-dataset.ts`: `count(executor)`.
- `src/validation/shacl/core-validation.service.ts`: de telling in het incrementele pad.
- `docs/architecture/incrementele-validatie.md`: de limiet.
- `tests/core-incremental-limit.e2e-spec.ts` (nieuw): met een limiet van 12 triples weigeren een batch en een dry run die erboven zouden komen, met `ValidationResourceLimit`. Een write tot de limiet lukt.

## Verificatie

- `npm run typecheck` en `npm run build`.
- `npx vitest run tests` tegen een tijdelijke PostgreSQL 16: 28 testbestanden, 205 tests geslaagd.
- De nieuwe test faalt zonder deze wijziging.

## Opmerkingen

- Gevonden bij de WebArchi-kant van de incrementele validatie, kort na de merge van #23. Zonder de instelling verandert er niets.
