# Log lines escape the error texts and certificate subjects they carry (#214, #88)

## Summary

Every log line that carries the text of an error now writes it through `escapeLogText` or `stackForLog` (`src/common/log-text.ts`): the characters that can break or disguise a line are written as `\uXXXX` escapes, and the error's message, or the first line of its stack, is cut to 256 characters. Before, these lines wrote it as it was: those of `DatabaseService` about a failed `ROLLBACK`, a certificate reload and the end of a pool (#88); the two of `TlsContextService` about a replaced certificate, the warnings of `watchFiles` ("Watching … failed", "Cannot watch …"), which both services log, and the line of a failed start in `src/main.ts` (#214). A certificate's subject, of which only the line feeds were replaced, is escaped as well. `tests/source-rules.spec.ts` lists none of these lines any more, so a new one fails it.

## Changes included

- `src/infrastructure/db/database.service.ts`: a failed `ROLLBACK` logs `stackForLog(rollbackError)`, like the other database errors, instead of the raw stack. "Reloading the database TLS files failed", "Cannot load the replaced database TLS files", "Cannot connect with the replaced database TLS files" and "Ending a database pool failed" write the error's message as `escapeLogText(boundedText(errorMessage(error)))`, the form of `src/common/errors/http-error.util.ts`.
- `src/infrastructure/files/watch-files.ts`: its two warnings escape and cut the error's message. `TlsContextService` and `DatabaseService` log the warning as they get it, so the escaping is done where the text is put together.
- `src/infrastructure/tls/tls-context.service.ts`: "Cannot load the replaced TLS certificate" and "Cannot apply the replaced TLS certificate" write the error's message in the same form.
- `src/infrastructure/tls/watched-pem-material.ts`: `checkCertificatePair` escapes the subject of its summary once its lines are joined. The summary's subject is used only in log lines: "Serving the renewed TLS certificate for …" and the client certificate in the database lines.
- `src/main.ts`: a failed start logs `stackForLog(error)`, and a value that is no `Error` with a stack as its text, escaped and cut.
- Tests:
  - `tests/db/database-error-log.spec.ts`: a `ROLLBACK` that fails with a message holding `\r\n`, U+202E and more than 256 characters; the first line of the logged stack is escaped and cut.
  - `tests/tls/tls-context.spec.ts`: a replacement that fails to load, and one that `setSecureContext` refuses, with such a message, each logged as one line with the message escaped and cut; and a renewed certificate whose subject holds U+202E, U+0085 and U+009B, logged as one line with them escaped.
  - `tests/files/watch-files.spec.ts` (new): both warnings, with `node:fs`'s `watch` mocked to throw or to emit such an error.
  - `tests/start-failure.spec.ts` (new): imports `src/main.ts` with `parseEnv` mocked to throw an `Error` with such a message, and a string; the line is escaped and cut, the frames of the stack stay on their own lines, and the exit code is 1.
  - `tests/source-rules.spec.ts`: the lists under #88 and #214 are removed.
- `AGENTS.md`, the rule on log lines: no lines are listed any more. ADR 0003 and `docs/api/api-layer.md` ("Error handling") no longer say that a failed `ROLLBACK` and the certificate reload are logged without the escaping.

## Verification

- Each new test fails on `main` at `941b4ea`: the raw U+202E and line break of the message, or of the subject, reach the line, and nothing is cut. `tests/start-failure.spec.ts` also fails with the catch handler of `main` put back into `src/main.ts`.
- `npm run check:format`, `npm run check:lint`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` against a disposable PostgreSQL 16 (121 files, 2061 tests) and `npm run check:mutations` (16 of 16 mutations rejected) pass.
- The independent review follows on the pull request.

## Remarks

- What is logged does not change (#69, ADR 0003): the same texts, escaped and cut.
- The folder in the warnings of `watchFiles` and the file names in the other lines come from the configuration, and are not an error's text: they stay as they are.
- A certificate's subject is escaped and not cut: it comes from a certificate that the operator installs, and #214 asks for the escaping.
