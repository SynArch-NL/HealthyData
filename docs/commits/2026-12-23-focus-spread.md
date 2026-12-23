# Lists without a bound are added to arrays with a loop, not spread into push

## Summary

Issue [#300](https://github.com/SynArch-NL/HealthyData/issues/300). With `SHACL_INCREMENTAL_VALIDATION=true`, `affectedFocusNodes` (`src/validation/shacl/core-incremental.ts`) added the focus nodes of each read pattern with `focus.push(...frontier)`. A spread passes each element of the list as an argument of the call, and V8 refuses a call with more than about 125,000 arguments, at Node's default stack size, with `RangeError: Maximum call stack size exceeded`. A write whose change reached that many focus nodes, from its own triples or from a step over the stored data, answered `500` in incremental validation, where a full validation of the same write passed. The focus nodes are now added with a loop.

The other spreads into `push` in `src/` whose list has no bound below that limit are changed the same way, and `tests/source-rules.spec.ts` now lists the spreads into `push` in `src/`, so that a new one fails until it is listed with its bound.

## Changes included

- **`src/validation/shacl/core-incremental.ts`:** `affectedFocusNodes` adds the frontier of each read pattern with a loop.
- **`src/validation/shacl/worker/shapes.ts`:** the shape check adds the members of an `sh:and`, `sh:or` or `sh:xone` list to the shape references with a loop. A list is bounded only by the shapes graph, which `SHACL_MAX_DATA_TRIPLES` bounds: at its default of 250,000, up to 125,000 members, and more with a larger setting.
- **`src/validation/shacl/worker/report.ts`:** `messageParts` adds the parts of the text before each placeholder of a message with a loop. `named` gives up to three parts for each 66 characters of a text of at most `REPORT_MAX_CHARACTERS` (4,000,000): up to about 180,000.
- **`src/validation/shacl/shape.repository.ts`:** the summaries of the stored shapes add the triples of each node of an `sh:in` list with a loop. The triples of one subject have no bound.
- **`tests/validation/affected-focus-nodes.spec.ts` (new):** `affectedFocusNodes` collects 200,000 focus nodes, once from the triples of the change and once from a step over the stored data.
- **`tests/source-rules.helper.ts`, `tests/source-rules.spec.ts`:** `spreadsIntoPush` finds the spread arguments of the calls of `push` in `src/`. The rule lists the two of `src/validation/shacl/worker/validate.ts` under #302, and a sample shows the forms it sees and that a spread into an array literal is no violation.
- **`AGENTS.md`:** the rule and its check in the table of rules.

## Verification

- Both tests of `tests/validation/affected-focus-nodes.spec.ts` fail on the base of this branch (`130ce51`) with `RangeError: Maximum call stack size exceeded` at the spread in `affectedFocusNodes`, and pass with the change.
- With the four files of `src/` as on the base, the new rule of `tests/source-rules.spec.ts` fails with the four spreads as new violations; with the change it passes.
- **The independent review:** one reviewer for all lenses, as the change is small; I checked each finding against the code. No security finding.
  - **One P2, fixed.** The row in AGENTS.md's Rules table did not name its known gap: the two spreads of `worker/validate.ts`, which stay until #302.
  - **Two P3s:**
    - "about 125,000 arguments" holds at Node's default stack size; the worker's larger stack allows about 499,000. The row and this note now say so.
    - Issue #300 excluded the worker's spreads "that #293 changes", and #293 was closed. The exception moves to #302, as recorded there.
  - **Seen and left:** `spreadsIntoPush` does not see `push.apply`, `push.call`, `a['push'](...)`, or spreads into `unshift`, `splice` or `Math.max`. None is in `src/`, and the issue asks for `push`.

## Remarks

- **Left to #302.** The worker collects the results of a validation with two spreads into `push` in `src/validation/shacl/worker/validate.ts`, one for each shape in incremental validation and one for a full validation. Issue [#302](https://github.com/SynArch-NL/HealthyData/issues/302) changes how the worker collects its results, at those lines, so they stay as they are here. `tests/source-rules.spec.ts` lists both under #302: the rule fails once they are gone, until their lines are removed from it.
- **Other spreads into calls.** The rule checks spreads into `push` only, as the issue asks. The other spread arguments of calls in `src/` have a bound: `Math.max` over the parts of a route and over the routes (`src/api/request-body-values.ts`), the decorators of the error statuses of an operation (`src/api/error-responses.ts`), and the optional qualifier of a typed value (`src/infrastructure/onedb-values/value-storage.service.ts`).
- A spread into an array literal (`[...a, ...b]`) builds the array by iteration and has no such limit.
