# Term-kind tables: review fixes

## Summary

Codex's review of #42 (`e2286c4`) found three P2s in the split's migration and the repair script: the session function that decides whether an unannotated stored string was an IRI accepted hosts that the API's parser (`new URL()`) rejects, so a valid string literal such as `http://999.999.999.999` or `http://[::::]` would have become an IRI; a port with more digits than a `bigint` holds raised an error that aborted the whole schema run; and `sql/OneDB Deduplicate Existing Values.sql`, which runs before the schema on a database with duplicates, now referenced `dtIri`, which such a database does not have yet. This commit fixes all three.

## Changes included

- **The IRI check of the split** (`sql/OneDB Postgres.sql`, `pg_temp.onedb_looks_like_iri`): the port is compared after its leading zeros are dropped and only when it has at most five digits, so any length of digits is judged without a cast that can overflow. A bracketed host must contain a colon and is parsed by PostgreSQL's `inet` type, so `[::::]` and `[1.2.3.4]` are refused as the WHATWG parser refuses them (`%` and `/` inside the brackets too). A host whose last label is a number (decimal, `0x` hexadecimal, or octal with a leading zero) is parsed as an IPv4 address as the WHATWG parser does: at most four labels, each decimal, hexadecimal or octal, the first ones at most 255, the last one below 256 to the power of the remaining bytes; `999.999.999.999`, `1.2.3.4.5`, `12345678901`, `08.1.1.1`, `4294967296` and `1..2` are refused, `1.2.3`, `0x7f.1`, `127.1`, `012.1.1.1`, `4294967295` and `1.2.3.4.` accepted. Other hosts are judged on forbidden characters as before.
- **The repair script** (`sql/OneDB Deduplicate Existing Values.sql`): a table that the database does not have yet is skipped (`to_regclass`), so the script still repairs a database from before the split; a comment says why `dtTypedLiteral` and `dtLangString` are left out (unique within their datatype or language, and no databases from before their constraints).
- **Tests** (`tests/schema-term-kind-split.e2e-spec.ts`): the corpus of the equivalence test gains the host cases above, accepted and refused, each checked against `looksLikeAbsoluteUri`; a new test drops `dtIri`, runs the repair script, and re-applies the schema.

## Verification

- `npx vitest run tests/schema-term-kind-split.e2e-spec.ts` against a disposable PostgreSQL 16: 3 tests pass; the full suite in the pull request's CI and locally before the push.

## Remarks

- The function still mirrors the WHATWG parser by approximation: it does not percent-decode or IDNA-map a domain, so a domain with a percent-encoded forbidden character passes as an IRI. No such value can be stored by the API as an IRI, and a string literal with one is unlikely; the preview copies of the consumers hold none.
