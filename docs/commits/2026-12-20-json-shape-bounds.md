# The JSON shape's in values fit the default heap, and its IRIs have a maximum length

## Summary

`POST /validation/subjects/:subjectValueListId` takes a JSON shape, which `CoreValidationService.explicit` converts to RDF and the validation worker validates. The owner decided on 2026-12-20 that the route stays and is bounded ([#259](https://github.com/SynArch-NL/HealthyData/issues/259), [#249](https://github.com/SynArch-NL/HealthyData/issues/249)).

- **The `in` values** ([#259](https://github.com/SynArch-NL/HealthyData/issues/259)). `VALIDATION_SHAPE_MAX_IN_VALUES` took up to 50,000, and its comment and the note of #151 said that 50,000 values took 3.1 s and 100,000 ran out of the default heap. Measured again on the worker of today, a child process (ADR 0012), with the default heap of 1,024 MiB, all values on one property ran out of the heap from 12,000 on, whatever their kind or length. The worker read the members of an `sh:in` list into an array of grapoi's items, each of which holds the path to it from the shape, so their memory grew with the square of their number. It now reads them one at a time and keeps only their terms, and the memory grows with the number of values. The values then cost the most spread over 1,000 properties, the default of `VALIDATION_SHAPE_MAX_PROPERTIES`: there 21,000 validated and 22,000 ran out of the heap. The maximum is now 15,000, a margin of a quarter: 15,000 values validated in every layout on a heap of 768 MiB, each in under 4 s. The default stays 10,000. `scripts/measure-shape-in-values.ts` repeats the measurement.
- **The IRIs** ([#249](https://github.com/SynArch-NL/HealthyData/issues/249)). The shape's `id` and `targetClass`, and the `path` and `class` of each property, took any length within the body limit. The validator names the nodes of the shape's RDF lists after `id`, two for each `in` value, and the worker gets each of them as a string of its own, so a long `id` multiplied with the values. Each of these IRIs now has at most 2,048 characters; a longer one answers `400` with the maximum.

## Changes included

- `src/validation/shacl/worker/validate.ts`: `members()`, which reads the list of an `sh:in` or `sh:languageIn`, maps each of grapoi's items to its term as it reads it (`Array.from` with a mapping), rather than spreading all the items into an array first.
- `src/config/env.schema.ts`: `VALIDATION_SHAPE_MAX_IN_VALUES` takes at most 15,000 (was 50,000), and its default stays 10,000; its comment gives the measurement and names the script.
- `src/api/validation/validation.contracts.ts`: `SHAPE_IRI_MAX_LENGTH` (2,048), with `@MaxLength` and the OpenAPI `maxLength` on `ShapeDefinitionDto.id` and `.targetClass` and on `ShapePropertyDefinitionDto.path` and `.class`. The description of `in` names the default and the most the setting takes.
- `scripts/measure-shape-in-values.ts` (new): validates a shape with the largest `VALIDATION_SHAPE_MAX_IN_VALUES` the schema takes, or a given number of values, in each layout, through the route's mapper and `CoreValidationService.explicit`, without a database, each in a worker of its own. The layouts: all values on one property, as IRIs, with a subject that violates `sh:in` or conforms to it, as strings, as IRIs that fill `HTTP_BODY_LIMIT_BYTES`, and with the shape's IRIs at 2,048 characters; and the values spread over 10, 100, 1,000 (the default of `VALIDATION_SHAPE_MAX_PROPERTIES`) and 10,000 properties (its maximum). `--search` also finds the most values that validate in each layout. It exits with 1 when a layout fails at the largest maximum. It takes the heap from `SHACL_WORKER_MAX_OLD_GENERATION_MB`.
- Tests:
  - `tests/request-bounds.e2e-spec.ts`: each of the four IRIs at 2,048 characters answers `200`, and at 2,049 `400` with the message that names the field and the maximum.
  - `tests/validation/explicit-shapes.spec.ts`: 8,000 `in` values of one property validate on a worker heap of 256 MiB.
  - `tests/request-bounds-config.spec.ts`: `VALIDATION_SHAPE_MAX_IN_VALUES` takes at most 15,000; for every maximum of a request, a value above it fails with the maximum in the message.
- Documents: the README (a paragraph after the table of the maxima with the measurement and the script, and the maximum of the IRIs under "Legacy JSON shape adapters"), `docs/api/api-layer.md` (the maximum of the `in` values and of the IRIs), `.env.example` (the maximum); and in the decision index (`docs/architecture/README.md`), the row of the legacy JSON shape routes, which records the owner's decision that they stay and are bounded.

## Verification

- `npx tsx scripts/measure-shape-in-values.ts`, on Node 22 with the default heap and body limit, at the new maximum:

  ```text
  VALIDATION_SHAPE_MAX_IN_VALUES takes at most 15000. Worker heap 1024 MiB, body limit 8388608 bytes, Node v22.23.5.
  one property, IRIs: 15000 values, body 0.8 MiB: validated in 2.2 s (valid false, 1 errors), worker peak RSS 341 MiB
  one property, IRIs, the subject conforms: 15000 values, body 0.8 MiB: validated in 2.3 s (valid true, 0 errors), worker peak RSS 339 MiB
  one property, strings: 15000 values, body 0.3 MiB: validated in 2.3 s (valid false, 1 errors), worker peak RSS 343 MiB
  one property, IRIs that fill the body limit: 15000 values, body 8.0 MiB: validated in 2.4 s (valid false, 0 errors, truncated), worker peak RSS 374 MiB
  one property, IRIs, the shape's IRIs of 2048 characters: 15000 values, body 0.8 MiB: validated in 3.0 s (valid false, 1 errors), worker peak RSS 508 MiB
  10 properties, IRIs: 15000 values, body 0.8 MiB: validated in 1.4 s (valid false, 10 errors), worker peak RSS 314 MiB
  100 properties, IRIs: 15000 values, body 0.8 MiB: validated in 1.6 s (valid false, 100 errors), worker peak RSS 356 MiB
  1000 properties, IRIs: 15000 values, body 0.9 MiB: validated in 2.8 s (valid false, 1000 errors), worker peak RSS 903 MiB
  10000 properties, IRIs: 15000 values, body 1.4 MiB: validated in 3.4 s (valid false, 1000 errors, truncated), worker peak RSS 499 MiB
  ```

- The same with `SHACL_WORKER_MAX_OLD_GENERATION_MB=768`, three quarters of the default heap: every layout validated at 15,000 values, the slowest, 10,000 properties, in 3.0 s, and 1,000 properties in 2.6 s.
- `npx tsx scripts/measure-shape-in-values.ts --search`, the most values that validate per layout, to within 1,000:

  ```text
  one property, IRIs: 115000 values validate, 116000 do not
  one property, IRIs, the subject conforms: 118000 values validate, 119000 do not
  one property, strings: 117000 values validate, 118000 do not
  one property, IRIs that fill the body limit: 118000 values validate, 119000 do not
  one property, IRIs, the shape's IRIs of 2048 characters: 69000 values validate, 70000 do not
  10 properties, IRIs: 124000 values validate, 125000 do not
  100 properties, IRIs: 89000 values validate, 90000 do not
  1000 properties, IRIs: 21000 values validate, 22000 do not
  10000 properties, IRIs: 119000 values validate, 120000 do not
  ```

  The layouts of one property stopped at the time limit of an audit, `SHACL_AUDIT_TIMEOUT_MS` (300 s), but for the one with the shape's IRIs at 2,048 characters, which stopped at the heap, as the layouts of more properties did. The worker's peak resident memory grows towards the heap limit before V8 collects, so the smallest heap that validates a shape is what it needs. Before the list was read one at a time, each layout of one property stopped at 11,000 values (12,000 did not validate), and 8,000 values needed more than 512 MiB of the heap.
- Each new test fails without its change, undone on a copy of the file and restored afterwards:
  - with `members()` spreading grapoi's items into an array, `validates 8,000 in values of one property on a worker heap of 256 MiB (#259)` fails with `SHACL worker heap limit exceeded`; read one at a time, the 8,000 values validated on a heap of 160 MiB;
  - a maximum of 8,000 or of 15,001 fails `take VALIDATION_SHAPE_MAX_IN_VALUES from 1 to [10000,15000]`, and a default of 8,000 fails `have defaults that no request of a known consumer reaches`;
  - the `@MaxLength` of each of the four IRI fields, removed one at a time, fails `takes the IRIs of a JSON shape up to 2048 characters (#249)`.
- The full check: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL: 1,996 tests passed, 115 files; `npm run check:mutations`: 16 of 16 mutations rejected.
- The independent review follows on the pull request.

## Remarks

- **An installation that sets more than 15,000 fails at startup**, with zod's message, which names the maximum: `Invalid environment configuration: VALIDATION_SHAPE_MAX_IN_VALUES: Too big: expected number to be <=15000`. The test of the maxima checks this message for every maximum of a request. An installation that sets between 15,001 and 50,000, which `main` took, has to lower it.
- **The default does not change.** An earlier commit of this branch lowered it to 8,000 with the maximum, since zod does not check a default against the bounds before it; with the list read one at a time, 10,000 values need less than three quarters of the default heap in every layout. No consumer sends a JSON shape (the note of #151), so no known request changes.
- **The time on one property** still grows faster than the number of values: grapoi's walk of a list gives each member the path to it from the shape, which the worker no longer keeps but grapoi still builds. 15,000 values took 2.3 s, 64,000 took 43 to 48 s, and at most 115,000 to 118,000 validated within the time limit of an audit, `SHACL_AUDIT_TIMEOUT_MS` (300 s). The maximum keeps the validation in seconds, far below that limit and below `DB_LOCK_TIMEOUT_MS`, the most a write waits while the route holds the validation lock.
- **The measurement of #151.** Its note does not record the layout of its shape. Spread over 10, 100 or 10,000 properties, 89,000 to 124,000 values validated on the default heap, and 64,000 in 3.3 to 4.8 s, so a shape of many properties would explain 50,000 values in 3.1 s. The issue found the same in the worker thread before ADR 0012: 30,000 values on one property ran out of the heap in either kind of worker.
- **The length of the values** made little difference: on one property, IRIs that fill the body limit of 8 MiB validated as far as short IRIs and strings, 115,000 to 118,000 values, where the time limit stopped each of them. The `in` values are triple components and keep their own bounds. The length of the shape's IRIs does count: with its `id` at 2,048 characters, which names the nodes of its lists, 69,000 values validated on one property.
- **The measurement runs from the TypeScript sources**, through tsx, so the worker loads the hook of `npm run dev`, which keeps about 19 MiB of its heap (ADR 0012); the build of the reference image has a little more room.
- **The maximum length of the IRIs is a constant of its own.** HD has no bound for the length of an IRI: those of a triple are bounded by the body limit and stored as `text`, and `MAX_ROUTE_PARAM_LENGTH` bounds the parameters of a path, which are ids. 2,048 characters is a common limit for the length of a URL, which the sitemaps protocol uses, for one, and far above an IRI that names a shape, a class or a predicate, and the measurement includes a shape whose IRIs have that length. `source` and `description` are no IRIs and do not reach the validator.

## Merge of `main`

`main` brought the report path IRIs (#237), which added a sentence on the legacy JSON shape's `path` to the paragraph of the legacy routes in `docs/api/api-layer.md`. This change rewrote the same paragraph with the maxima, so the two conflicted. The resolution keeps both: the sentence of #237 before the members of `sh:in`, and this change's maxima of the `in` values and of the IRIs. The full check ran again after the merge; see the pull request for the counts.
