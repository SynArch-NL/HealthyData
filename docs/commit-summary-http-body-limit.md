# Commit-samenvatting: configureerbare HTTP-bodylimiet

## Scope

Een transactionele generieke triplebatch kon de standaard Fastify-bodylimiet van 1 MiB overschrijden. De request werd dan afgewezen voordat verwerking of opslag begon, maar kwam als `500` terug.

## Wijzigingen

- `HTTP_BODY_LIMIT_BYTES` is een generieke HealthyData-configuratieoptie met standaard 8 MiB en een bovengrens van 64 MiB.
- De Fastify-adapter gebruikt deze limiet voor alle HTTP-routes, zonder domein- of client-specifieke uitzonderingen.
- Een Fastify-fout met een geldige HTTP-status, waaronder een te grote requestbody, behoudt die status in de uniforme foutrespons; een te grote body geeft daarom `413`.

## Validatie

- Contracttest voor de standaardconfiguratie en een batch-grote body boven 1 MiB.
- Contracttest voor `413` bij een overschreden limiet.
- Typecheck en gerichte HealthyData-contracttest uitgevoerd.
