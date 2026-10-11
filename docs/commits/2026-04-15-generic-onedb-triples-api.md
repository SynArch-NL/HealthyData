# Generic OneDB Triple API

## Summary

This change set further develops the generic OneDB core API with public triple endpoints on top of the existing PostgreSQL schema, without adding new storage tables.

The API now exposes generic create/read operations through `POST /triples`, `GET /triples` and `GET /triples/:tripleId`, with semantically neutral DTOs, optional filters and OpenAPI documentation. Persistent storage stays strictly limited to `Triples`, `valueList`, `dataTypes` and the existing `dt*` tables.

## Changes included

- `src/api/triples/`
  - new NestJS module, controller, DTO contracts and request mapping for generic triple endpoints
- `src/app.setup.ts`
  - shared HTTP configuration added for `ValidationPipe`, error handling and Swagger registration
- `src/main.ts`
  - the app bootstrap now runs the shared HTTP configuration and OpenAPI registration
- `src/infrastructure/onedb-triples/`
  - generic filter support added for reads on `Triples`
  - service extended with create/read operations for neutral triple queries
- `src/infrastructure/onedb-values/`
  - exact-value lookup added so semantic filters work through the existing `valueList` + `dt*` storage model
- `README.md`
  - documentation added on the generic triple routes, the schema objects in use, Linux compatibility and why there are deliberately no `/specification`, `/mapping` or `/data` routes
- `tests/`
  - unit and e2e tests added for generic triple filters, API contracts and endpoint behavior

## Schema objects in use

- `Triples`
- `valueList`
- `dataTypes`
- `dtTinyInt`
- `dtSmallInt`
- `dtInt`
- `dtBigInt`
- `dtNumeric`
- `dtChar`
- `dtVarChar`
- `dtNChar`
- `dtNVarChar`
- `dtNVarCharMax`
- `dtBit`

## Why No Separate Specification, Mapping And Data Routes

- the core API must stay semantically neutral and must not interpret triples substantively through route names
- the same triples can be read as specification, mapping or data depending on context
- contextual typing of `openEHR:value` belongs in SHACL or shape-like validation on top of the core API
- screen-oriented or use-case-specific compositions belong in a separate composition API or application layer

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run build`
- `npm run test`
- `npm run test:e2e`

## Remarks

- Persistent storage stays strictly within the existing OneDB PostgreSQL schema.
- The runtime choices stay Linux-compatible: Node.js, TypeScript, NestJS, Fastify and PostgreSQL without a heavy ORM.
- The generic filters work through exact value and `valueList` selection and introduce no new persistent structures.
