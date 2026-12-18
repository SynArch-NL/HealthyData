# The work for a validation report does not grow with long texts

## Summary

Issue [#222](https://github.com/SynArch-NL/HealthyData/issues/222). A report has a limit on its length, but the work of making it had none. For each result, HD built the messages and turned them into JSON to see whether they fit, also for a nested result that had just been refused for another focus node. It also made a sort key with the whole IRI of the shape. And the engine itself keeps a text with the whole IRI of the shape and the focus node for each result.

With a message or an IRI of hundreds of thousands of characters, one validation took the whole time limit or the memory of the worker. The answer was then `503` `ValidationTimeout` or `ValidationResourceLimit`, where a cut report would do. Such a shape can be stored with `sh:severity sh:Warning`, after which each write that validates it answers `503`, and the validation lock is held meanwhile. Storing it takes `shapes:write`. No real shapes graph is known that comes near these sizes.

The length of a text, its place in the order and its identity are now worked out once for each term, path and constraint. The three cases of the issue took 14 seconds, more than 40 seconds or all memory, and now take 0.3 seconds.

## Changes included

All in `src/validation/shacl/core-worker-source.ts`:

- **The messages of a constraint are measured once.** They are the same for each constraint of one shape and component, apart from the values. HD splits a message into its texts and values once, adds up the lengths of the texts, and counts the places of each value. The length for a result is that sum plus the length of each value times its places, so a value of its own for each result costs no more work. The length of a value is known once, also for a value that is a text, such as a pattern. The text itself is made only for a result that the report keeps.
- **HD fills in the placeholders itself,** where it let the engine fill in marks before. The engine made and kept a text for each result. Which messages apply, and which placeholders are filled in, stays as the engine has it.
- **Sort keys have a long text by its start and a hash.** The order stays the same for texts that differ in their first 300 characters; for a value, these start with its term kind. The short text is a copy, as a slice of a long text would keep the whole text in memory.
- **The engine tells validations apart by short texts.** The worker replaces its method `Context.prototype.id`; [ADR 0006](../architecture/adr-0006-deviations-from-shacl-core.md) describes it. A test fails when an update of the engine changes that method or the text it makes of the paths.
- **The limit on looking through messages (`budget.search`) is gone.** Each text is looked through once, so it is no longer needed. It could leave out a result that did fit.

Besides that:

- **Tests** in `report-contract.spec.ts`: ten shapes and datasets that took the time or memory of the worker on `main` or on an earlier version of this change, results that fit after long ones that do not, the order of long texts, validations that reach one value by other paths or from other focus nodes, the length of each result to the character, the message of each constraint of a shape and of a constraint component, and a label in a message after any character.
- **ADR 0006, its row in the index, and `docs/api/api-layer.md`** describe the replaced method and the order of long texts.

## Verification

- `npm run typecheck`, `npm run build`, `npm run check:build` and `npm test` (96 files, 1,580 tests) against a disposable PostgreSQL.
- The reports of `main` and of this branch are the same, byte for byte, for 20,000 random sets of shapes and data (about 350,000 results, about 5,900 of the reports cut), before and after the fixes of the review.
- An ordinary dataset takes the same time and memory as on `main`: 2.2 seconds for 110,000 triples, with a thousand results in the report.
- Behaviour broken on purpose, one change at a time and restored afterwards. Of 27 changes, 26 fail a test:
  - the engine's identity: its own method, or one without its hash, the focus node, the paths or the subject of a path, or with the whole focus node;
  - long texts: without their hash, by their hash alone, long from 30 or from 900 characters, the length of a label where that of its IRI counts, a long path or focus node whole in the sort key;
  - messages: those of another component, or the parts of another constraint; the separators, the values, the places of a value, the escapes, one character of a field or of a result not counted; the arguments or the shape not put back; the component's message or one form of placeholder not used; a label after a hexadecimal character not seen.

  The one that no test sees measures the messages again for each result: the parts of each message are still known, so it costs little time.
- Own review by two reviewers, one on the worker and one on the tests and documents, with each finding checked before it was fixed. One finding was a step back from `main`. The messages were measured again for each new set of values, and kept for each set. So a constraint with a value of its own for each result took 33 seconds where `main` took 1 second (six long messages and `sh:uniqueLang`, with a language for each of 990 focus nodes). With 50,000 messages it ran out of memory. They are now measured once for each shape and component, and the two cases take 0.7 and 1.2 seconds; two tests hold them.
- The other findings, all fixed:
  - Tests were missing for the paths and the focus node in the engine's identity, the order of long texts, the length of each result to the character, the message of each component of a shape, and a long focus node.
  - A test now holds the engine's method that the worker replaces.
  - The order of a long value was described wrongly.
  - A slice kept the whole long text in memory.
  - A comment and the status line of ADR 0006 were out of date.
- A second own review, of the fixes, found one more step back from `main`. A value that is a text was measured again for each result. HD's own `sh:pattern` passes its pattern as a text, so a pattern of 4,000,000 characters with 3,000 results took 29.5 seconds where `main` took 1.2 seconds. Its length is now known once; a test holds it. It also found that the test of the length of each result let a count one to three characters too long pass, and that no test held the copy of a short text. Both have a test now: the copy is the difference between 100 long values that fit in the worker's heap and values that do not.
- One finding stays without a test: what is known of the shapes is forgotten after each validation. Only a contrived case shows it. The same shapes, given with the request, would have to name a label in a `sh:message`, and the data would have to make that node a list node between two validations.

## Remarks

- **One difference in messages.** HD replaces the label of a node of the shapes' lists and paths with its IRI. It now looks at each text and each value alone. A `sh:message` that ends in 63 of the 64 characters of such a label, followed by a value that happens to supply the last one, keeps that text. `main` replaced it.
