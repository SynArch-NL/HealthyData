# Rules for requests, the OpenAPI document and bulk SQL are checked

## Summary

Issue [#154](https://github.com/SynArch-NL/HealthyData/issues/154), second part: the checks that need the running application or the database. A request field without its limits or its id check, an operation without a response schema and a statement that grows with its input now fail a test. `src/` is unchanged. What breaks a rule today is listed in the test under the issue that removes it.

## Changes included

- **Request DTOs** (`tests/dto-validation-metadata.spec.ts`), for every field that a body or a query has, those of nested DTOs included:
  - every array has a maximum length (`@ArrayMaxSize`);
  - every id and cursor, recognized by its name, has `@IsDatabaseId()`;
  - every nested field is required or optional, as before, and has `@ValidateNested()`.
- **OpenAPI** (`tests/auth/openapi-security.spec.ts`): every operation has a schema for its success response; `{ type: 'object' }` alone does not count.
- **Bulk SQL** (`tests/bulk-statements.e2e-spec.ts`, new): each method of a repository that holds a statement for a list runs against the database with one input and with 1,000. The text of its statements must be the same. Whatever else in `src/` holds SQL or calls `query()` is listed there by name, found through the syntax tree (`sqlHolders` in `source-rules.helper.ts`), so a new one fails the test until it is listed.
- **`tests/known-violations.helper.ts`** has the function that compares findings with the listed ones. It comes from `source-rules.spec.ts`, which uses it too.
- **AGENTS.md, "Rules"**: two new rows, and the check next to the rule on bulk SQL.

The route table of `tests/auth/route-scopes.spec.ts` already covers the routes that Fastify has registered, those outside a controller included, so that item of the issue needed no change.

## Verification

The violations of today:

| Rule | Listed | Issue |
| --- | --- | --- |
| Arrays | `items` of a batch, `insert` and `deleteTripleIds` of a transaction, and `properties` and `in` of a JSON shape | #151 |
| Response schemas | `GET /health`, `POST /triples/transaction` and `GET /validation/capabilities` | #130 |

Two arrays are accepted, `patterns` and `objects` of the subject search: their limits are settings, which the search checks.

Each violation below was applied alone and reverted. Of the files with the new checks, only the test named failed.

| Violation | Failing test |
| --- | --- |
| `findByIds` with a placeholder per id | "… has the same statements for 1 and for 1,000 inputs" |
| The lookup of stored IRIs with a parameter per IRI | the same, for the two methods that use it, and the reads of the stored shapes |
| A new repository method that calls `query()`; one that runs its SQL through `findMany`; a new function with SQL outside a class | "everything in src/ that holds SQL is listed here" |
| `TRIPLE_SEARCH_MAX_PATTERNS` with a higher maximum | "the subject search adds two array parameters for a pattern…" |
| `deleteTripleIds` without `@IsDatabaseId()`; `subjectId` with `@IsString()` in its place; a new field `ids` without it | "checks every id and cursor of a body or a query with @IsDatabaseId()" |
| A new array without a maximum; a new array without `@IsArray()` | "gives every array of a request a maximum length" |
| `insert` without `@IsDefined()`; `insert` without `@ValidateNested()` | "marks every nested DTO field as required…" |
| `GET /triples` without the type of its response; an operation that has a schema, listed | "gives every operation a schema for its success response" |

`npm run typecheck`, `npm run build`, `npm run check:build` and `npm test` (96 files, 1,533 tests) against a disposable PostgreSQL.

## Remarks

- The statement test names `TripleService.mutateTriples`, which holds one `DELETE` with an array parameter, and does not run it. `source-rules.spec.ts` lists that statement by its text, under #143.
- The subject search adds two array parameters per pattern. It takes at most `TRIPLE_SEARCH_MAX_PATTERNS` patterns, at most 50, and the comment in `findSubjectIdsMatchingPatterns` says why it is one `EXISTS` per pattern. The test states that number.
- An id is found by its name: `id`, `ids`, one that ends in `Id` or `Ids`, or a cursor. `id` of a JSON shape is not a database id and is accepted. The ids of a path are no DTO fields; one that is not a `bigint` answers `500` today ([#67](https://github.com/SynArch-NL/HealthyData/issues/67)).
- An array without `@IsArray()` is seen when its type is written as `string[]`, not as `readonly string[]` or a union, for which TypeScript emits `Object`. No DTO has such a field.
- Own review (correctness, tests and documentation): one P2 and seven P3, all fixed. The P2: the statement test did not see methods that run their SQL through `findMany`, nor functions outside a class.
