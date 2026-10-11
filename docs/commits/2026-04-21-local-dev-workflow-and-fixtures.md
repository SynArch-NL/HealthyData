# Local Dev Workflow And Fixtures

## Summary

This change set adds a simple and reproducible local development workflow for the generic OneDB core API.

The repository now contains a compact Docker Compose setup with PostgreSQL and the API, a schema init path for the existing OneDB PostgreSQL schema, generic seed/fixture scripts, npm scripts for development and integration tests, and a simple Postman collection to test the generic API flow locally right away.

## Changes included

- `docker-compose.yml`
  - compact development stack added with only `postgres` and `api`
  - health checks and volume mounts added for reproducible local starts
- `Dockerfile`
  - lightweight Node.js runtime added for the API container
- `docker/postgres/initdb/`
  - init script added that applies the existing `sql/OneDB Postgres.sql` schema
- `sql/fixtures/`
  - idempotent generic fixtures added for a minimal datatype catalog, generic URI values and generic triples
- `scripts/`
  - `seed.ts` added to load fixtures into an existing OneDB database
  - `run-integration-tests.ts` added as a simple integration test runner
- `package.json`
  - npm scripts added for `dev`, `seed`, `test` and `test:integration`
- `postman/`
  - simple collection and local environment added for the generic API flow
- `README.md`
  - local startup steps, reset steps, the seed flow and direct generic API trial steps added
- `tsconfig.json`
  - script files included in the TypeScript typecheck

## Schema objects in use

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

The fixtures themselves write generic development data through the existing OneDB schema and add no new storage structures.

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:integration`
- `npm run seed`

In addition, the Postman JSON files were validated syntactically.

## Remarks

- The Docker Compose workflow deliberately stays small and contains no extra infrastructure beyond PostgreSQL and the API.
- The PostgreSQL init path uses the existing OneDB schema unchanged.
- The fixture data stays generic and introduces no screen-oriented or domain-specific models.
- As usual with the official PostgreSQL image, the init script only runs automatically on a fresh data volume.
