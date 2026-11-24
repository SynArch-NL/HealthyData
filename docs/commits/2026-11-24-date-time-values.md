# xsd:dateTime and xsd:date values are refused when invalid and read back as stored

## Summary

Issue [#117](https://github.com/SynArch-NL/HealthyData/issues/117). HD checked an `xsd:dateTime` only for a time zone at its end and then trusted JavaScript's `Date`, which accepts 30 February (as 2 March) and texts such as `April 15, 2026 13:45:00 Z`. Reading went wrong in another way: node-postgres turned a `timestamp without time zone` into a `Date` in the process's local time, and HD rebuilt the instant with `Date.UTC` from local fields, which mapped the years 0 to 99 to 1900 to 1999 (`0001-01-01` came back as `1901-01-01`) and, in a time zone with daylight saving, moved an instant in the skipped hour (`02:30Z` on 2026-03-29 came back as `03:30Z` in Europe/Amsterdam). The calendar check of `xsd:date` used `Date.UTC` too, and refused `0001-01-01` and `0099-12-31`. Fractions were cut to milliseconds without a word.

`xsd:dateTime` is now checked against its lexical form, with a calendar check, offsets up to 14 hours and years 0001 to 9999. It is stored in UTC to the millisecond, as before, which is the precision shacl-engine compares `xsd:dateTime` literals with. HD's pool has node-postgres read `date` and `timestamp` as PostgreSQL's text, so no value passes through local time, and the read builds the canonical form `YYYY-MM-DDThh:mm:ss.fffZ` from that text. A stored value with a year outside 0001 to 9999, which an older HD or SQL outside the API could write, is read as the XSD value it is.

## Changes included

- `src/domain/lexical/date-time.ts`: the lexical check, `isCalendarDate`, the canonical form, and `dateTimeFromStoredTimestamp`.
- `src/infrastructure/db/database.service.ts`: the pool reads `date` (OID 1082) and `timestamp` (OID 1114) as text; other types keep node-postgres's parsers.
- `src/infrastructure/onedb-values/value-read.service.ts`: reads both from text and refuses a `Date`.
- `src/infrastructure/onedb-values/one-db-value.mapping.ts`, `src/api/triples/triple-rdf-lexical-parsers.ts`: the calendar check of `xsd:date` through `isCalendarDate`.
- Tests: `tests/domain/lexical/value-lexical.spec.ts` (accepted and refused forms, the stored text, the calendar), `tests/onedb-values/value-read.service.spec.ts` (text as the driver now gives it; a `Date` is refused), `tests/db/database-type-parsers.spec.ts` (the pool's parsers) and `tests/date-time-values.e2e-spec.ts` (the steps of #117 through HTTP, in the time zone Europe/Amsterdam).
- `docs/api/api-layer.md` ("Dates and times") and the README's note on `dateTime`.

## Verification

- `npm run typecheck` passes; the full suite passes against a disposable PostgreSQL 16.
- Own review (correctness, security, tests and documentation, then a reviewer who tried to refute each finding): five findings stood and are fixed. A stored year after 9999 (which `main` wrote for `9999-12-31T23:59:59-05:00`) or BC made every read of it, and every write through the full validation, answer 500; the microseconds HD stored were finer than shacl-engine's comparisons, so a value could pass `sh:maxInclusive` and violate it as stored; five guards of the lexical check had no test; the note's list of refused inputs was incomplete; and a test comment was wrong.
- The e2e test reads `0001-01-01T00:00:00Z` and `2026-03-29T02:30:00Z` back unchanged in Europe/Amsterdam, which `main` returned as `1901-01-01T00:00:00.000Z` and `2026-03-29T03:30:00.000Z`.

## Remarks

- Inputs that were accepted before and are refused now: everything but `YYYY-MM-DDThh:mm:ss[.f](Z|±hh:mm)`, such as non-ISO texts (`April 15, 2026 13:45:00 Z`, a space instead of `T`), a time without seconds (`2026-04-15T13:45Z`), a date without a time (`2026-04-15Z`, `2026-04Z`), a lowercase `t` or `z`, an extended year (`+002026-…`); and dates that do not exist, offsets beyond 14 hours, and UTC years outside 0001 to 9999. The returned form is unchanged.
- `xsd:time` and the duplicate lexical rules in the API and the storage mapping stay for #122 and #140.
- Codex's review: a value stored by SQL outside the API with a finer fraction than milliseconds was returned with up to six fraction digits, against the documented `.fffZ`; the read now cuts it to milliseconds, as before this change.
