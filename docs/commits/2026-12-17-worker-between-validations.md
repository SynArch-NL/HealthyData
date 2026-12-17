# A stopped validation worker is replaced at once, and a refusal names a list node by its IRI (#216)

## Summary

`CoreValidationService` listened to its worker only while a validation ran. A worker that stopped in between stayed in use: the next validation was posted to a thread that no longer existed, waited for its whole time limit with the validation lock held, and answered `503` `ValidationTimeout`. An `error` of the worker in that time had no listener and would have ended the process. The service now forgets a worker as soon as it fails or ends.

The worker labels the nodes of the shapes' RDF lists and paths with a hash of their IRI. That label reached clients in two refusals, in `shapeId`, `sourceShape` and `appliedShapeIds`, and in the engine's messages. They now have the IRI.

## Changes included

- `src/validation/shacl/core-validation.service.ts`: `startWorker` creates the worker with listeners for `error` and `exit` that last as long as the worker does. They drop it and log one warning, "SHACL validation worker ended between validations: …", unless a validation, the timeout or a shutdown has already handled its end. The listeners of a validation come first, so that such an end is logged and answered once, as before.
- `src/validation/shacl/core-worker-source.ts`: `Malformed RDF list at …` and `Recursive shape dependency at …` name the node by its IRI. So do `shapeId`, `sourceShape` and `appliedShapeIds` when a list or path node is a shape as well. In a result's `message`, the engine's `_:<label>` becomes `<IRI>`, and a label in the members of `sh:in`, which the engine writes without brackets, becomes the IRI. Results are ordered by the shape's IRI in that case too.
- `docs/api/api-layer.md`: refusals and messages name nodes by their IRI; what happens with a worker that ends between validations.
- Tests: four in `tests/validation/worker-recovery.spec.ts`, three in `tests/validation/report-contract.spec.ts`, one in `tests/validation/shape-refusals.spec.ts`, where five others now assert the whole message.

## Verification

- On `main`, a validation after the worker had stopped answered `ValidationTimeout` after the full limit of 3 seconds that was set; now it gives its verdict in 0.07 seconds.
- Ten deliberate defects, one per part of the change (a missing listener, no check for a replaced worker, the listeners in the other order, each label passed on as it is), each fail the test meant for it.
- `npm run typecheck`, `npm run build`, `npm run check:build` and the full `npm test` pass (96 files, 1,379 tests).

## Remarks

- A request that reaches a worker in the moment between its end and the `exit` event is answered as one whose worker stopped during the validation: `503` `ValidationEngineFailure`, retryable.
- A message is translated by its text: 64 hexadecimal digits that are the SHA-256 of the IRI of a list or path node of the shapes become that IRI, also when a literal spells them. Other hashes stay.
