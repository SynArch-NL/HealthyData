# The JSON shape's in values fit the default heap, and its IRIs have a maximum length

## Summary

`POST /validation/subjects/:subjectValueListId` takes a JSON shape, which `CoreValidationService.explicit` converts to RDF and the validation worker validates. The owner decided on 2026-12-20 that the route stays and is bounded ([#259](https://github.com/SynArch-NL/HealthyData/issues/259), [#249](https://github.com/SynArch-NL/HealthyData/issues/249)).

- **The `in` values** ([#259](https://github.com/SynArch-NL/HealthyData/issues/259)). `VALIDATION_SHAPE_MAX_IN_VALUES` took up to 50,000, and its comment and the note of #151 said that 50,000 values took 3.1 s and 100,000 ran out of the default heap. Measured again on the worker of today, a child process (ADR 0012), with the default heap of 1,024 MiB: the values cost the most when they are all on one property, where their memory grows faster than their number. There 11,000 validated and 12,000 ran out of the heap, whatever the kind or the length of the values; spread over more properties, more values validate. The maximum is now 8,000, and so is the default, which was 10,000: 8,000 values validated on a heap of 640 MiB in the most expensive layouts. `scripts/measure-shape-in-values.ts` repeats the measurement.
- **The IRIs** ([#249](https://github.com/SynArch-NL/HealthyData/issues/249)). The shape's `id` and `targetClass`, and the `path` and `class` of each property, took any length within the body limit. The validator names the nodes of the shape's RDF lists after `id`, two for each `in` value, and the worker gets each of them as a string of its own, so a long `id` multiplied with the values. Each of these IRIs now has at most 2,048 characters; a longer one answers `400` with the maximum.

## Changes included

- `src/config/env.schema.ts`: `VALIDATION_SHAPE_MAX_IN_VALUES` takes at most 8,000 (was 50,000) and defaults to 8,000 (was 10,000); its comment gives the measurement and names the script.
- `src/api/validation/validation.contracts.ts`: `SHAPE_IRI_MAX_LENGTH` (2,048), with `@MaxLength` and the OpenAPI `maxLength` on `ShapeDefinitionDto.id` and `.targetClass` and on `ShapePropertyDefinitionDto.path` and `.class`. The description of `in` names the default of 8,000, which is also the most the setting takes.
- `scripts/measure-shape-in-values.ts` (new): validates a shape with the largest `VALIDATION_SHAPE_MAX_IN_VALUES` the schema takes, or a given number of values, in each layout, through the route's mapper and `CoreValidationService.explicit`, without a database, each in a worker of its own. The layouts: all values on one property, as IRIs, with a subject that violates `sh:in` or conforms to it, as strings, as IRIs that fill `HTTP_BODY_LIMIT_BYTES`, and with the shape's IRIs at 2,048 characters; and the values spread over 10, 100, 1,000 (the default of `VALIDATION_SHAPE_MAX_PROPERTIES`) and 10,000 properties (its maximum). `--search` also finds the most values that validate in each layout. It exits with 1 when a layout fails at the largest maximum. It takes the heap from `SHACL_WORKER_MAX_OLD_GENERATION_MB`.
- Tests:
  - `tests/request-bounds.e2e-spec.ts`: each of the four IRIs at 2,048 characters answers `200`, and at 2,049 `400` with the message that names the field and the maximum.
  - `tests/request-bounds-config.spec.ts`: `VALIDATION_SHAPE_MAX_IN_VALUES` defaults to 8,000 and takes at most 8,000; for every maximum of a request, a value above it fails with the maximum in the message.
  - `tests/validation.request-mapper.spec.ts`: the mapper with the new default.
- Documents: the README (the default in the table of the maxima, a paragraph after it with the measurement and the script, and the maximum of the IRIs under "Legacy JSON shape adapters"), `docs/api/api-layer.md` (the maximum of the `in` values and of the IRIs), `.env.example` (the default and its maximum).

## Verification

- `npx tsx scripts/measure-shape-in-values.ts`, on Node 22 with the default heap and body limit, at the new maximum:

  ```text
  VALIDATION_SHAPE_MAX_IN_VALUES takes at most 8000. Worker heap 1024 MiB, body limit 8388608 bytes, Node v22.23.5.
  one property, IRIs: 8000 values, body 0.4 MiB: validated in 1.2 s (valid false, 1 errors), worker peak RSS 634 MiB
  one property, IRIs, the subject conforms: 8000 values, body 0.4 MiB: validated in 1.2 s (valid true, 0 errors), worker peak RSS 628 MiB
  one property, strings: 8000 values, body 0.2 MiB: validated in 1.2 s (valid false, 1 errors), worker peak RSS 633 MiB
  one property, IRIs that fill the body limit: 8000 values, body 8.0 MiB: validated in 1.2 s (valid false, 0 errors, truncated), worker peak RSS 648 MiB
  one property, IRIs, the shape's IRIs of 2048 characters: 8000 values, body 0.4 MiB: validated in 1.3 s (valid false, 1 errors), worker peak RSS 721 MiB
  10 properties, IRIs: 8000 values, body 0.4 MiB: validated in 0.8 s (valid false, 10 errors), worker peak RSS 262 MiB
  100 properties, IRIs: 8000 values, body 0.4 MiB: validated in 0.8 s (valid false, 100 errors), worker peak RSS 279 MiB
  1000 properties, IRIs: 8000 values, body 0.5 MiB: validated in 1.3 s (valid false, 1000 errors), worker peak RSS 592 MiB
  10000 properties, IRIs: 8000 values, body 0.9 MiB: validated in 1.9 s (valid false, 1000 errors, truncated), worker peak RSS 407 MiB
  ```

- `npx tsx scripts/measure-shape-in-values.ts --search`, the most values that validate per layout, to within 1,000:

  ```text
  one property, IRIs: 11000 values validate, 12000 do not
  one property, IRIs, the subject conforms: 11000 values validate, 12000 do not
  one property, strings: 11000 values validate, 12000 do not
  one property, IRIs that fill the body limit: 11000 values validate, 12000 do not
  one property, IRIs, the shape's IRIs of 2048 characters: 11000 values validate, 12000 do not
  10 properties, IRIs: 76000 values validate, 77000 do not
  100 properties, IRIs: 89000 values validate, 90000 do not
  1000 properties, IRIs: 21000 values validate, 22000 do not
  10000 properties, IRIs: 120000 values validate, 121000 do not
  ```

  The worker's peak resident memory grows towards the heap limit before V8 collects, so the smallest heap that validates a shape, below, is what it needs.

- The smallest heap, from `SHACL_WORKER_MAX_OLD_GENERATION_MB` and a given number of values, for all values on one property, with short IRIs and with the shape's IRIs at 2,048 characters alike: 8,000 values failed on 512 MiB and validated on 640 MiB; 10,000 failed on 768 MiB and validated on 896 MiB. With `SHACL_WORKER_MAX_OLD_GENERATION_MB=640`, every layout validated at 8,000 values.
- Each new test fails without its change, undone on a copy of the file and restored afterwards: the old maximum of 50,000 fails `take VALIDATION_SHAPE_MAX_IN_VALUES from 1 to [8000,8000]`, the old default of 10,000 fails `have defaults that no request of a known consumer reaches`, and the `@MaxLength` of each of the four fields, removed one at a time, fails `takes the IRIs of a JSON shape up to 2048 characters (#249)`.
- The full check: `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents` pass; `npm test` against a disposable PostgreSQL: 1,995 tests passed, 115 files; `npm run check:mutations`: 16 of 16 mutations rejected.
- The independent review follows on the pull request.

## Remarks

- **An installation that sets more than 8,000 fails at startup**, with zod's message, which names the maximum: `Invalid environment configuration: VALIDATION_SHAPE_MAX_IN_VALUES: Too big: expected number to be <=8000`. The test of the maxima checks this message for every maximum of a request.
- **The default goes down with the maximum.** zod does not check a default against the bounds before it: with a maximum of 8,000 and the default of 10,000 the schema still gave 10,000. 10,000 values on one property validated on the default heap, but needed more than 768 MiB of it, a margin below 25%; 8,000 needed at most 640 MiB. No consumer sends a JSON shape (the note of #151), so no known request changes.
- **The measurement of #151.** Its note does not record the layout of its shape. Spread over 10 to 10,000 properties, 21,000 to 120,000 values validated on the default heap, so a shape of many properties would explain 50,000 values in 3.1 s. The issue found the same in the worker thread before ADR 0012: 30,000 values on one property ran out of the heap in either kind of worker.
- **The length of the values** made no difference to the most that validated, to within 1,000: IRIs that fill the body limit of 8 MiB validated as far as short ones. The `in` values are triple components and keep their own bounds.
- **The measurement runs from the TypeScript sources**, through tsx, so the worker loads the hook of `npm run dev`, which keeps about 19 MiB of its heap (ADR 0012); the build of the reference image has a little more room.
- **The maximum length of the IRIs is a constant of its own.** HD has no bound for the length of an IRI: those of a triple are bounded by the body limit and stored as `text`, and `MAX_ROUTE_PARAM_LENGTH` bounds the parameters of a path, which are ids. 2,048 characters is a common limit for the length of a URL, which the sitemaps protocol uses, for one, and far above an IRI that names a shape, a class or a predicate, and the measurement includes a shape whose IRIs have that length. `source` and `description` are no IRIs and do not reach the validator.
