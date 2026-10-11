# Core API Boundaries And Validation Ports

## Summary

This change set further tightens the architectural boundary of the generic OneDB core API, without extending the existing PostgreSQL storage model.

The documentation now records explicitly which responsibilities do and do not belong in the core API. In addition, the validation layer uses generic contracts for shape catalogs and subject graph access, so the orchestration becomes conceptually more loosely coupled to the concrete OneDB/PostgreSQL implementation.

## Changes included

- `docs/architecture/`
  - new architecture documentation added that explicitly records the boundaries of the generic core API
  - clear description of which responsibilities fall within the core and which explicitly stay outside it
- `README.md`
  - main documentation extended with a reference to the architectural boundaries
  - generic runtime boundaries of the core API made more explicit
- `src/validation/shacl/`
  - `ShapeCatalog` contract added for generic shape resolution
  - `SubjectGraphRepository` contract added for generic subject graph access and class checks
  - new `OneDbSubjectGraphRepository` added as the concrete OneDB/PostgreSQL adapter
  - `ShapeResolutionService` switched to depend on the generic shape catalog contract
  - `SubjectShapeValidationService` switched to depend on a generic subject graph repository contract
- `src/validation/validation.module.ts`
  - dependency wiring extended so generic contracts are bound to concrete adapters through NestJS tokens
- `tests/validation/`
  - unit tests added for the new OneDB subject graph adapter
  - unit tests added for the contract-driven validation orchestration
  - shape resolution test adapted to the new catalog contract

## Schema objects in use

- `Triples`
- `valueList`
- `dataTypes`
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

## Verification

The following checks were run locally and passed:

- `npm run typecheck`
- `npm run build`
- `npm run test`

Targeted coverage added or extended for:

- `tests/validation/shape-resolution.service.spec.ts`
- `tests/validation/onedb-subject-graph.repository.spec.ts`
- `tests/validation/subject-shape-validation.service.spec.ts`

## Remarks

- Persistent storage stays strictly within the existing OneDB schema; no new tables or other storage structures were added.
- The core API stays generic: no screen-oriented endpoints, no view assemblers and no domain-specific runtime use cases.
- The validation layer is now built more explicitly around generic ports, while the concrete OneDB/PostgreSQL reading stays isolated in an adapter.
- The known health log nuance around `AllExceptionsFilter` still exists and was deliberately left out of this iteration.
