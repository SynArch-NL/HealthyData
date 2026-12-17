# The values in a validation message stay text, within the length of a report

## Summary

Issue [#220](https://github.com/SynArch-NL/HealthyData/issues/220). A validation message can name the value of its constraint, in the engine's own text (`Value must be {$hasValue}`) or through a placeholder in a `sh:message`. shacl-engine put that value in with `String.replace` and the value as the replacement string, which had two effects:

- A value could change the message: JavaScript reads `` $` ``, `$'`, `$&` and `$$` in such a string as instructions, and the engine looked for `{?hasValue}` in what it had just filled in.
- Nothing limited the messages while they were made. One value repeated in many messages, a value that repeats the text before it, many long messages or a long list in `sh:in` or `sh:languageIn` asked for more memory than a text may have. That ended the whole process, not only the validation worker.

A client with the scope `shapes:write` could store such a shape with a severity that blocks nothing, before any data matched its target. From then on each validation that applied it ended the process.

The values now reach the message as text, and messages that a report cannot hold are not made: the report is cut and marked `truncated`.

## Changes included

All in `src/validation/shacl/core-worker-source.ts`:

- **`messageOf` puts the values in the messages.** The engine makes the messages of a result when they are first read, from the values in `result.args`. The worker first adds up the length that the messages of the shape will have with their values, because the engine keeps each text that it makes. When they fit, it gives the engine a short mark for each value and puts the values in itself.
- **`compileIn` and `compileLanguageIn` replace the engine's checks** of `sh:in` and `sh:languageIn`, through the engine's `validations` option. The verdicts are the same. The engine joined the members into one text for each result, also when no message showed it; now each result refers to the one list.
- **The hash that tells whether the shapes changed** is made from a hash per triple. It was made from all shapes as one text, which could be too long as well. The hash now also has the kind of the subject and the predicate: a literal and an IRI of one spelling gave the same hash, so shapes with the one were judged with the kept shapes of the other.

Besides that:

- **`package.json`**: `@rdfjs/to-ntriples` 3.0.1 (MIT) becomes a direct dependency. shacl-engine already installs it and writes the terms in its messages with it, so the messages keep their form.
- **Tests** in `report-contract.spec.ts`: the four sequences and a placeholder in a value; the form of a number, a language tag, a datatype, an escape and a list; eight kinds of shape whose messages a report cannot hold; shapes that are too long for one text; messages that just fit; many results whose messages are too long only with their value; and nested results, reported more than once or left out. In `core-validation.spec.ts`: shapes that differ from the previous ones only in the kind of a subject or a predicate, or in the language or the datatype of a value.
- **ADR 0006** and the index describe the two replaced checks.

## Verification

- `npm run typecheck`, `npm run build`, `npm run check:build` and `npm test` (95 files, 1,528 tests) against a disposable PostgreSQL, after `main` was merged in.
- On `main`, the shapes that ended the process were run first, each in a process of its own: exit code 134. On this branch each gives a truncated report, within 2 seconds in those runs.
- The reports of `main` and of this branch are the same, byte for byte, for random sets of shapes and data in which no value has one of the four sequences or a placeholder: 12,000 sets (about 216,000 results) for the present version, after more than 50,000 sets for earlier ones. They cover every constraint with a value in its message, lists with double, empty and language-tagged members, up to three `sh:message` texts with up to four placeholders, nested shapes, and nodes of the shapes' lists as values.
- Behaviour broken on purpose, one change at a time and restored afterwards. Each fails a test: no check before the engine makes the messages, or one without the values; placeholders counted in full; no check of the messages of the constraint component; the length of a list or the language of a value not counted; the values not put back for the next result; the engine's own `sh:pattern`, `sh:in` or `sh:languageIn`; list members not unique; a language tag that matches only in full; the shapes hashed as one text; the hash without the kind of the subject or the predicate, the language or the datatype. One has no test, that the separators of a list count: it shows only as memory, with about 17,000 messages.
- Own review of the first version, in two parts, with a third reviewer who tried to refute the findings: two P1, four P2 and four P3, none refuted. That version let the engine fill in the values through functions that counted. It did not count the messages of a constraint component, kept a text for every result and so ran the worker out of memory where `main` did not, and left `sh:in` and the hash as they were. The version described here replaces it.
- Own review of this version: one P1, one P2 and three P3, all fixed. The P1 was a long language tag, which did not count and could still end the process. The P2 was the kind of the subject in the hash, as on `main`. The P3 were the separators of a list, which did not count either, two tests close to the memory limit of the worker, and a comment.
- `main` was merged in after [#221](https://github.com/SynArch-NL/HealthyData/issues/221), which gave HD its own check of `sh:pattern` through the same `validations` option. Two places of `core-worker-source.ts` conflicted, the functions and the option. Both sides stay: the option has three entries, and the full check ran again.
- Own review of the merge and of the fixes before it: nothing was lost in the merge, and three P3. Two are fixed: many results whose messages were made before they were refused ran the worker out of memory where `main` did not, and the hash lacked the kind of the predicate. The third stays, as on `main`: one value with tens of millions of characters to escape ends the process, which takes a body limit of about 32 MiB or more. That is [#226](https://github.com/SynArch-NL/HealthyData/issues/226).

## Remarks

- The messages depend on three things that the engine does not document: it reads `result.args` only when a message is first read, it replaces the first `{$name}` and the first `{?name}`, and it leaves the rest of a message as it is. The tests fail when an update changes one of them.
- The replaced checks end when shacl-engine no longer makes a text of the members for each result.
- Long IRIs in a path or in the names of shapes and nodes are still written out for each result. That costs time and the worker's memory (`503`), and belongs to [#222](https://github.com/SynArch-NL/HealthyData/issues/222).
