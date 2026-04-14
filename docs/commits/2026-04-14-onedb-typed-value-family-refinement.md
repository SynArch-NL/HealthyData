# OneDB Typed Value Family Refinement

## Samenvatting

Deze wijzigingsset verfijnt de typed-value infrastructuur verder op basis van het bestaande OneDB PostgreSQL-schema.

De integer-opslag kiest nu de kleinst passende OneDB integer-tabel, de tekstopslag kiest de best passende tabel binnen de char/varchar/nchar/nvarchar-familie, en de numeric-family is vereenvoudigd naar alleen `dtNumeric`.

Daarnaast is het PostgreSQL-schema bijgewerkt zodat `dtDecimal` niet langer als actief schema-object wordt aangemaakt. De definitie blijft als legacy-comment aanwezig met toelichting dat dit onderscheid uit de oorspronkelijke T-SQL-opzet komt en in PostgreSQL praktisch niet bestaat.

## Opgenomen wijzigingen

- `src/infrastructure/onedb-values/one-db-value.mapping.ts`
  - best-fit mapping toegevoegd voor integer- en tekstfamilies
  - numeric-opslag vereenvoudigd naar alleen `dtNumeric`
  - verwijzingen naar `dtDecimal` verwijderd uit de actieve mapping
- `src/infrastructure/onedb-values/one-db-value.types.ts`
  - typed-value type-unions opgeschoond en afgestemd op de actieve opslag
- `tests/onedb-values/`
  - unit tests en integratietests uitgebreid en aangepast aan de verfijnde family-keuzes
- `README.md`
  - documentatie bijgewerkt voor integer best-fit, tekst best-fit en numeric-only opslag
- `sql/OneDB Postgres.sql`
  - `dtDecimal` uitgecommentarieerd als legacy-context
  - toelichting toegevoegd waarom PostgreSQL hier standaardiseert op `dtNumeric`

## Verificatie

De volgende checks zijn lokaal uitgevoerd en geslaagd:

- `npm run typecheck`
- `npm run test`
- `npm run test:e2e`

## Opmerkingen

- De backend verwijst niet langer actief naar `dtDecimal`.
- Het PostgreSQL-schema behoudt de historische context van `dtDecimal` alleen nog in comments.
- `dataTypes.id = 5` wordt in dit PostgreSQL-schema niet meer actief ingevoerd.
