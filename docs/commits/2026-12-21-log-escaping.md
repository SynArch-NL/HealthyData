# Log lines escape the error texts and certificate subjects they carry (#214, #88)

## Summary

Every log line that carries the text of an error now writes it through `escapeLogText` or `stackForLog` (`src/common/log-text.ts`): the characters that can break or disguise a line are written as `\uXXXX` escapes, and the error's message, or the first line of its stack, is cut to 256 characters (4,096 for a failed start, whose text is HD's and its configuration's). Before, these lines wrote it as it was: those of `DatabaseService` about a failed `ROLLBACK`, a certificate reload and the end of a pool (#88); the two of `TlsContextService` about a replaced certificate, the warnings of `watchFiles` ("Watching … failed", "Cannot watch …"), which both services log, and the line of a failed start in `src/main.ts` (#214). A certificate's subject, of which only the line feeds were replaced, is escaped as well. `tests/source-rules.spec.ts` lists none of these lines any more, so a new one fails it.

## Changes included

- `src/infrastructure/db/database.service.ts`: a failed `ROLLBACK` logs `stackForLog(rollbackError)`, like the other database errors, instead of the raw stack. "Reloading the database TLS files failed", "Cannot load the replaced database TLS files", "Cannot connect with the replaced database TLS files" and "Ending a database pool failed" write the error's message as `escapeLogText(boundedText(errorMessage(error)))`, the form of `src/common/errors/http-error.util.ts`.
- `src/infrastructure/files/watch-files.ts`: its two warnings escape and cut the error's message. `TlsContextService` and `DatabaseService` log the warning as they get it, so the escaping is done where the text is put together.
- `src/infrastructure/tls/tls-context.service.ts`: "Cannot load the replaced TLS certificate" and "Cannot apply the replaced TLS certificate" write the error's message in the same form.
- `src/infrastructure/tls/watched-pem-material.ts`: `checkCertificatePair` escapes the subject of its summary once its lines are joined. The summary's subject is used only in log lines: "Serving the renewed TLS certificate for …" and the client certificate in the database lines.
- `src/main.ts`: a failure that reaches its catch (its configuration, or the listener) logs `stackForLog(error, LONG_LOG_TEXT_MAX_LENGTH)`, and a value that is no `Error` with a stack as its text, escaped and cut at 4,096 characters, not 256: the text is HD's and its configuration's, and the error of an invalid configuration names every problem on one line, with what the operator has to do. `stackForLog` takes the bound of its first line as an optional second argument, and `src/common/log-text.ts` exports the bound of 4,096 characters as `LONG_LOG_TEXT_MAX_LENGTH`. An error while Nest creates the modules does not reach that catch: Nest logs it itself.
- Tests:
  - `tests/db/database-error-log.spec.ts`: a `ROLLBACK` that fails with a message holding `\r\n`, U+202E and more than 256 characters; the first line of the logged stack is escaped and cut.
  - `tests/tls/tls-context.spec.ts`: a replacement that fails to load, and one that `setSecureContext` refuses, with such a message, each logged as one line with the message escaped and cut; and a renewed certificate whose subject holds U+202E, U+0085 and U+009B, logged as one line with them escaped.
  - `tests/files/watch-files.spec.ts` (new): both warnings, with `node:fs`'s `watch` mocked to throw or to emit such an error.
  - `tests/start-failure.spec.ts` (new): imports `src/main.ts` with `parseEnv` mocked to throw an `Error` with such a message, and a string; the line is escaped and cut at 4,096 characters, the frames of the stack stay on their own lines, and the exit code is 1. The error of `parseEnv` itself for a configuration with four problems, over 256 characters, reaches the line whole.
  - `tests/source-rules.spec.ts`: the lists under #88 and #214 are removed. The rule on log lines takes `stackForLog` with its bound as a second argument as escaping, as it takes `escapeLogText` only without its second argument, which keeps line breaks; a sample checks it.
- `AGENTS.md`, the rule on log lines: no lines are listed any more. ADR 0003 and `docs/api/api-layer.md` ("Error handling") no longer say that a failed `ROLLBACK` and the certificate reload are logged without the escaping.

## Verification

- Each new test fails on `main` at `941b4ea`: the raw U+202E and line break of the message, or of the subject, reach the line, and nothing is cut. `tests/start-failure.spec.ts` also fails with the catch handler of `main` put back into `src/main.ts`.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` against a disposable PostgreSQL 16 (121 files, 2062 tests) and `npm run check:mutations` (16 of 16 mutations rejected) pass.
- The own review (two reviewers, correctness and edge cases; tests, documents and security; then a check of each finding) found no P0 or P1. Fixed:
  - P2: the failed start cut the error of an invalid configuration at 256 characters, so an operator lost the instruction of a removed variable (`unset TRIPLE_MUTATION_TOKEN`) and the problems after it; it is cut at 4,096 now, as above.
  - P3: the comment of `tests/start-failure.spec.ts` and this note no longer say that every failed start reaches the line.
  - P3: `tests/start-failure.spec.ts` has a timeout of 30 s, as it loads the whole application.
- Stays, P3: no test checks the bound of the reload, load, connect and pool-end lines of `DatabaseService`, only their escaping; each is the same expression as the tested lines. Seen and left, P3, outside the diff: an error while Nest creates the modules is logged by Nest, unescaped; a literal `\u000a` in a message looks like an escaped line break, and adds no line.

## Remarks

- What is logged does not change (#69, ADR 0003): the same texts, escaped and cut.
- The folder in the warnings of `watchFiles` and the file names in the other lines come from the configuration, and are not an error's text: they stay as they are.
- A certificate's subject is escaped and not cut: it comes from a certificate that the operator installs, and #214 asks for the escaping.
