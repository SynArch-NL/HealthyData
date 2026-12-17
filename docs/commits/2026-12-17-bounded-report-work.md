# The work for a validation report does not grow with long texts

## Summary

Issue [#222](https://github.com/SynArch-NL/HealthyData/issues/222). A report has a limit on its length, but the work of making it had none. For each result, HD built the messages and turned them into JSON to see whether they fit, also for a nested result that had just been refused for another focus node. It also made a sort key with the whole IRI of the shape. And the engine itself keeps a text with the whole IRI of the shape and the focus node for each result.

With a message or an IRI of hundreds of thousands of characters, one validation took the whole time limit or the memory of the worker. The answer was then `503` `ValidationTimeout` or `ValidationResourceLimit`, where a cut report would do. Such a shape can be stored with `sh:severity sh:Warning`, after which each write that validates it answers `503`, and the validation lock is held meanwhile. Storing it takes `shapes:write`. No real shapes graph is known that comes near these sizes.

The length of a text, its place in the order and its identity are now worked out once for each term, path and constraint. The three cases of the issue took 14 seconds, more than 40 seconds or all memory, and now take 0.3 seconds.

## Changes included

All in `src/validation/shacl/core-worker-source.ts`:

- **The messages of a constraint are measured once.** They are the same for each result of a constraint: its shape, component and values decide them. HD splits a message into its texts and values and adds up their lengths. The text itself is made only for a result that the report keeps.
- **HD fills in the placeholders itself,** where it let the engine fill in marks before. The engine made and kept a text for each result. Which messages apply, and which placeholders are filled in, stays as the engine has it.
- **Sort keys have a long text by its start and a hash.** The order stays the same for texts that differ in their first 300 characters.
- **The engine tells validations apart by short texts.** The worker replaces its method `Context.prototype.id`; [ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md) describes it.
- **The limit on looking through messages (`budget.search`) is gone.** Each text is looked through once, so it is no longer needed. It could leave out a result that did fit.

Besides that:

- **Tests** in `report-contract.spec.ts`: five shapes with a long text that take the time or memory of the worker without this change, results that fit after long ones that do not, long texts that differ only at the end, the message of each constraint of a shape and of a constraint component, and a label after a character that a label can have.
- **ADR 0006, its row in the index, and `docs/api/api-layer.md`** describe the replaced method and the order of long texts.

## Verification

- `npm run typecheck`, `npm run build`, `npm run check:build` and `npm test` (96 files, 1,570 tests) against a disposable PostgreSQL.
- The reports of `main` and of this branch are the same, byte for byte, for 20,000 random sets of shapes and data (about 350,000 results, about 5,900 of the reports cut).
- An ordinary dataset takes the same time and memory as on `main`: 2.2 seconds for 110,000 triples, with a thousand results in the report.
- Behaviour broken on purpose, one change at a time and restored afterwards. Seventeen of eighteen changes fail a test: the engine's own identity; an identity without its hash or the focus node; a long text without its hash; the length of a label where that of its IRI counts; a long path whole in the sort key; the message of another constraint or component; the separators, the values, the escapes or one character of a field not counted; the arguments or the shape not put back; the component's message or one form of placeholder not used; a label after a hexadecimal character not seen. An identity without the paths shows only in the random comparison.

## Remarks

- **One difference in messages.** HD replaces the label of a node of the shapes' lists and paths with its IRI. It now looks at each text and each value alone. A `sh:message` that ends in 63 of the 64 characters of such a label, followed by a value that happens to supply the last one, keeps that text. `main` replaced it.
