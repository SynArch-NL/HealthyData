# A stopped validation worker is replaced at once, and a refusal names a list node by its IRI (#216)

## Summary

`CoreValidationService` listened to its worker only while a validation ran. A worker that stopped in between stayed in use: the next validation was posted to a thread that no longer existed, waited for its whole time limit with the validation lock held, and answered `503` `ValidationTimeout`. An `error` of the worker in that time had no listener and would have ended the process. The service now forgets a worker as soon as it fails or ends.

The worker labels the nodes of the shapes' RDF lists and paths with a hash of their IRI. That label reached clients in two refusals, in `shapeId`, `sourceShape` and `appliedShapeIds`, and in the engine's messages. They now have the IRI.

## Changes included

- `src/validation/shacl/core-validation.service.ts`: `startWorker` creates the worker with listeners for `error` and `exit` that last as long as the worker does. They drop it and log one warning, "SHACL validation worker ended between validations: …", unless a validation, the timeout or a shutdown has already handled its end. The listeners of a validation come first, so that such an end is logged and answered once, as before. Once the service stops, a validation that still comes, or that waited, gets the retryable `503` instead of a new worker that nothing would stop.
- `src/validation/shacl/core-worker-source.ts`: `Malformed RDF list at …` and `Recursive shape dependency at …` name the node by its IRI. So do `shapeId`, `sourceShape` and `appliedShapeIds` when a list or path node is a shape as well, and the results are ordered by that IRI. In a result's `message`, `namedText` replaces the labels after the engine has filled it: `_:<label>` becomes `<IRI>`, and a member of `sh:in`, which the engine writes without brackets, the IRI alone. A message that would pass the limit on the length of a report this way is not built, and its result is left out as one that is too long (`truncated`).
- `docs/api/api-layer.md`: refusals and messages name nodes by their IRI; what happens with a worker that ends between validations.
- Tests: five new ones in `tests/validation/worker-recovery.spec.ts`, where the crash during a validation now also checks the log, five in `tests/validation/report-contract.spec.ts`, and one in `tests/validation/shape-refusals.spec.ts`, where five others now assert the whole message.

## Verification

- On `main`, a validation after the worker had stopped answered `ValidationTimeout` after the full limit of 3 seconds that was set; now it gives its verdict in 0.07 seconds.
- Deliberate defects in each part of the change each fail a test: a listener or the check for a replaced worker left out, the listeners of a validation after the others (for `error` and for `exit`), a worker started during the shutdown, each label passed on as it is, the old sort key, and for the messages: no names, no brackets, no limit, not marked as truncated, the text after the last label lost, and a label missed after a hexadecimal character.
- Reports of 3,138 validations of random shapes, stored and explicit (about 32,800 results), equal those of `main` once its labels are translated.
- `npm run typecheck`, `npm run build`, `npm run check:build` and the full `npm test` pass (96 files, 1,382 tests).
- Own review before the pull request was marked ready, in two rounds. The first (correctness, security, tests and documentation) found one P1 and six P3: the first version looked up the labels in the finished message without a limit, so a request of 4 MB could end the process. The second reviewed the answer to it, which gave the engine the IRIs to fill in, and found one P2 and four P3: that text had no limit either, and the work on `sh:in` was done twice. `namedText` replaced it. The requests and shapes of both rounds now give what `main` gives, in about the same time and memory. Slower is only a report with many long messages while the shapes have list or path nodes: 300 nested results with a message of 3,200,000 characters each take 11 seconds instead of 3.

## Remarks

- A request that reaches a worker in the moment between its end and the event that reports it is answered as one whose worker ended during the validation: `503` `ValidationEngineFailure`, retryable unless the worker crashed.
- A validation that waits behind another one when the service stops got a verdict from a worker that nothing stopped; it now gets the retryable `503`.
- A text that spells the label of a node, in a shape's own `sh:message` or in a literal, has its IRI in the message too. Only a text made for it holds the SHA-256 of such an IRI.
- The review found two defects that `main` has too: the engine reads `$` sequences in a constraint's value as instructions when it fills a message (#220; an IRI of megabytes, filled in for many placeholders, can end the process as well), and `sh:pattern` judges a list node by its label (#221).
