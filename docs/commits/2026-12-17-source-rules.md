# Rules for the code of `src/` are checked

## Summary

Issue [#154](https://github.com/SynArch-NL/HealthyData/issues/154), first part: the checks that need only the source. Rules of AGENTS.md about layers, SQL, injection, constants and log lines, which a review had to watch, now fail a test. `src/` is unchanged. What breaks a rule today is listed in the test under the issue that removes it.

## Changes included

- `tests/source-rules.helper.ts`: reads `src/` through the TypeScript compiler API and its type checker, and returns one line per violation, without a line number.
- `tests/source-rules.spec.ts`: the rules, each with its list. A violation that is not listed fails, and so does a listed one that is gone, so a list only gets shorter. Samples of each form of a violation show that a check still sees it when its list is empty.
  - **Layers:** `src/domain` imports no other layer, Nest or `pg`; `src/infrastructure` does not import `src/api`; `src/auth` and `src/infrastructure/db` do not import each other. Type imports, re-exports and `import('…')` count.
  - **SQL** is in a `*.repository.ts`, `database.service.ts` or `core-dataset.ts`.
  - **Injection:** a constructor parameter of an injectable that is optional, may be `undefined` or has a default needs `@Optional()`; no `as Partial<…>` of an injected collaborator.
  - **Constants:** the SHACL, RDF and XSD namespaces, the key of the validation lock and the limits of `xsd:short`, `xsd:int` and `xsd:long` are each declared once. The source of the SHACL worker, a string, counts.
  - **Logs:** no logger call receives an error, its message or its stack other than through `escapeLogText` or `stackForLog`. The text is followed through constants, assignments, the functions of `src/` and the parameters they fill.
- AGENTS.md, "Rules": the check next to each rule, and a row for the three rules that had none.

## Verification

The violations of today, 55 in all:

| Rule | Listed | Issue |
| --- | --- | --- |
| Layers | 6 imports of `src/domain` (3 of them Nest's exceptions) and 5 between `src/auth` and `src/infrastructure/db` | #143 |
| SQL | the `DELETE` in `TripleService` | #143 |
| Optional parameters | `core` of `TripleService` and of `SubjectShapeValidationService` | #139 |
| Probed collaborators | `storeValuesInTransaction` in `TripleService` | #139 |
| | `readValues` in `ShapeRepository` | none yet |
| Namespaces | 28 copies in eight files of `src/validation/shacl` | #141 |
| Logs | the stack of a failed `ROLLBACK` | #88 |
| | five lines of `DatabaseService`, four of `TlsContextService` and one of `main.ts` | none yet |

Each violation below was applied alone to `src/` and reverted. The test of that rule failed each time, and no other test of the file.

| Violation | Failing test |
| --- | --- |
| A type import from infrastructure in `rdf-language-tag.ts`; from `src/api` in `triple.repository.ts`; from `src/infrastructure/db` in `client-credentials.ts`; from `src/auth` in `exclusive-queue.ts` | "a layer imports only what it may" |
| A `SELECT` with a filled-in table name in `value-storage.service.ts`; an `UPDATE` in `triples.request-mapper.ts` | "SQL is in repositories and adapters" |
| An optional `valueLookupService` in `ValueStorageService`; `core` of `TripleService` required, with its line still listed | "a constructor parameter of an injectable is optional only with @Optional()" |
| `this.valueLookupService as Partial<…>` in `ValueStorageService` | "no code asks whether an injected collaborator has a method of its class" |
| The XSD namespace in `triple-rdf-term-parser.ts` | "the SHACL, RDF and XSD namespaces are each declared once" |
| The lock statement in `triple.repository.ts` | "the key of the validation lock is declared once" |
| `2147483647n` in `one-db-value.mapping.ts` | "the limits of the bounded integer types are each declared once" |
| `escapeLogText` removed from the log line of the exception filter, of a failed batch item and of an engine failure; `error.stack` for `stackForLog(error)` in `DatabaseService`; a local function named `stackForLog`; the `ROLLBACK` line escaped, with its line still listed | "a log line has the text of an error only through escapeLogText or stackForLog" |

On Node 22 against a temporary PostgreSQL 16: `npm run typecheck`, `npm run build`, `npm run check:build` and the full suite (96 files, 1,372 tests). The new file takes about three seconds.

## Remarks

- Three casts to `Partial<…>` are no violation: the socket of a request (`client-certificate.ts`), the stream of a database connection (`database.service.ts`) and the HTTP server (`tls-context.service.ts`). Those objects come from a library and may lack the method; they are not injected.
- Two numbers equal a limit of `xsd:int` or `xsd:long` and mean something else: the largest value of a PostgreSQL setting (`MAX_SETTING_MS`) and the largest OneDB id (`DATABASE_ID_MAX`). The test accepts them with that reason.
- The log check also finds the line for an unhandled exception in `all-exceptions.filter.ts`. It is accepted: no `HttpException` reaches that line, so its message is one of two fixed texts. The check does not follow conditions.
- Limits of the checks: a number written as a calculation (`2 ** 31 - 1`) is not seen as a limit, and a method asked for with `typeof` alone is not seen as a probe.
- The test uses the TypeScript 6 API of the package `typescript`, as `npm run dev` does, because TypeScript 7.0 has no compiler API. [#111](https://github.com/SynArch-NL/HealthyData/issues/111), which removes that package, has to move this test as well.
- The other checks of #154 follow in later pull requests: DTOs, routes, OpenAPI, bulk SQL, lists, documents, dependencies, terms and the mutation sample.
