# Contributing

## Commitnotities

Bij elke codewijziging die in een commit wordt opgenomen, hoort ook een korte Markdown-samenvatting van die commit in de repository.

Gebruik hiervoor de map `docs/commits/`.

## Werkwijze

1. Maak voor de commit een nieuw Markdownbestand aan onder `docs/commits/`.
2. Gebruik een bestandsnaam die datum en onderwerp herkenbaar maakt, bijvoorbeeld `2026-04-14-workstation-test-enablement.md`.
3. Beschrijf minimaal:
   - de samenvatting van de wijziging
   - de opgenomen bestanden of wijzigingsgebieden
   - de uitgevoerde verificatie of tests
   - relevante opmerkingen of lokale aandachtspunten
4. Neem dit Markdownbestand mee in dezelfde commit als de codewijzigingen waarop het betrekking heeft.

## Lokale configuratie

- Lokale `.env` bestanden horen niet in Git thuis.
- Gebruik `.env.example` als uitgangspunt voor lokale configuratie.
- Tijdelijke lokale log- of testartefacten horen genegeerd te worden via `.gitignore`.
