# The values in a validation message stay text, within the length of a report

## Summary

Issue [#220](https://github.com/SynArch-NL/HealthyData/issues/220). A validation message can name the value of its constraint, in the engine's own text (`Value must be {$hasValue}`) or through a placeholder in a `sh:message`. shacl-engine put that value in with `String.replace` and the value as the replacement string, which had two effects:

- JavaScript reads `` $` ``, `$'`, `$&` and `$$` in such a string as instructions, so a value with one of them gave a wrong message.
- The messages had no limit while they were made. One value repeated in many messages, a value that repeats the text before it, or many long messages asked for more memory than a text may have. That ended the whole process, not only the validation worker.

A client with the scope `shapes:write` could store such a shape with a severity that blocks nothing, before any data matched its target. From then on each validation that applied it ended the process.

The values now reach the message as text, and messages that a report cannot hold are not made: the report is cut and marked `truncated`.

## Changes included

- **`src/validation/shacl/core-worker-source.ts`**, `messageOf`: the engine makes the messages of a result when they are first read, from the values in `result.args`. Before that, the worker replaces each value with a function that returns its text. JavaScript uses what a function returns as it is. The functions count the length too, together with the texts of `sh:message`, and return nothing once the messages are longer than twice what the report still has room for. The check of the finished result on the exact length stays.
- **`package.json`**: `@rdfjs/to-ntriples` 3.0.1 (MIT) becomes a direct dependency. shacl-engine already installs it and writes the terms in its messages with it, so the messages keep their form.
- **Tests** in `report-contract.spec.ts`: each of the four sequences in the messages of five constraints; the form of a number, a language tag, a datatype and an escape; the three kinds of shape that ended the process; a message that just fits; and a nested result that is tried again after its message turned out too long.

## Verification

- `npm run typecheck`, `npm run build`, `npm run check:build` and `npm test` (95 files, 1,472 tests) against a disposable PostgreSQL.
- The three shapes that ended the process were first run on `main`: each ends it with exit code 134. On this branch each gives a truncated report within 3 seconds.
- The reports of `main` and of this branch are the same, byte for byte, for 4,400 random sets of shapes and data without the four sequences (about 110,000 results, 1,486 cut reports). They cover every constraint with a value in its message, up to three `sh:message` texts with up to four placeholders, nested shapes, and texts of 400,000 characters.
- Behaviour broken on purpose, one change at a time and restored afterwards. Each fails a test: a value given as a string; the texts of `sh:message` not counted; the values not counted; the outcome not kept for a second try; a limit below what fits; a term not written as N-Triples.

## Remarks

- The messages depend on two things that the engine does not document: it reads `result.args` only when a message is first read, and it passes the value to `String.replace`. The tests fail when an update changes either.
- A long path and a long list in `sh:in` are still written out in full for each result. That costs the validation its worker (`503`), not the process, and belongs to [#222](https://github.com/SynArch-NL/HealthyData/issues/222).
