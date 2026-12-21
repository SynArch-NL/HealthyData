# Stored terms outside the IRI rules

Since [ADR 0009](../architecture/adr-0009-subjects-and-predicates-are-iris.md), HD writes a triple only when its subject and predicate are IRIs, and takes an IRI only when it follows the IRI grammar of that decision. What an older HD stored, or SQL outside the API, stays where it is. HD reads it, returns it, validates it and deletes it, and the `rdfTerm` of such an IRI, and each IRI in the `path` of a validation report, percent-encodes the characters that the grammar refuses: those that would end it, and those that would change how it is displayed. The two queries below list it, so that whoever owns the data can handle it.

They only read. Run them in `psql` as `onedb_owner` ([`erasing-values.md`](erasing-values.md), step 1) or as any role that may read the tables.

## Triples with a literal subject or predicate

```sql
SELECT t."id" AS "tripleId", ds."value" AS "subjectTable", dp."value" AS "predicateTable"
FROM "Triples" AS t
JOIN "valueList" AS s ON s."id" = t."subjectId"
JOIN "valueList" AS p ON p."id" = t."predicateId"
JOIN "dataTypes" AS ds ON ds."id" = s."dataTypeId"
JOIN "dataTypes" AS dp ON dp."id" = p."dataTypeId"
WHERE s."dataTypeId" <> 14 OR p."dataTypeId" <> 14
ORDER BY t."id";
```

`GET /triples/{tripleId}` returns such a triple with its terms. To handle one, delete it with `POST /triples/transaction` (`deleteTripleIds`). If it is still needed, insert it again in the same transaction with an IRI as its subject and predicate.

## Values outside the IRI grammar

```sql
SELECT 'IRI' AS "kind", v."id" AS "valueListId", i."value"
FROM "dtIri" AS i
LEFT JOIN "valueList" AS v ON v."dataTypeId" = 14 AND v."valueId" = i."id"
WHERE i."value" !~ '^[A-Za-z][A-Za-z0-9+.-]*:'
   OR i."value" ~ '[\u0001-\u0020\u007F-\u009F<>"{}|^`\\\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]|%(?![0-9A-Fa-f]{2})'
UNION ALL
SELECT 'datatype IRI', v."id", d."value"
FROM "literalDatatypes" AS d
LEFT JOIN "dtTypedLiteral" AS l ON l."datatypeId" = d."id"
LEFT JOIN "valueList" AS v ON v."dataTypeId" = 15 AND v."valueId" = l."id"
WHERE d."value" !~ '^[A-Za-z][A-Za-z0-9+.-]*:'
   OR d."value" ~ '[\u0001-\u0020\u007F-\u009F<>"{}|^`\\\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]|%(?![0-9A-Fa-f]{2})'
UNION ALL
SELECT 'xsd:anyURI literal', v."id", l."value"
FROM "dtTypedLiteral" AS l
JOIN "literalDatatypes" AS d ON d."id" = l."datatypeId"
LEFT JOIN "valueList" AS v ON v."dataTypeId" = 15 AND v."valueId" = l."id"
WHERE d."value" = 'http://www.w3.org/2001/XMLSchema#anyURI'
  AND l."value" ~ '[\u0001-\u0020\u007F-\u009F<>"{}|^`\\\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]|%(?![0-9A-Fa-f]{2})'
ORDER BY "kind", "valueListId";
```

The regular expressions are those of `src/domain/lexical/uri.ts`. The `valueListId` of an IRI or an `xsd:anyURI` literal is its row of `valueList`; a datatype IRI has a row for each literal of that datatype, with the literal's `valueListId`. A value needs its `valueListId` to be found again: `GET /triples` takes it as `subjectId`, `predicateId` or `objectId`. A search by its value answers `400`, because the API refuses the value as input (or, for a value that is outside the rules only by whitespace at its ends, looks for the trimmed value), and it stays so (decided on 2026-12-19, [#239](https://github.com/SynArch-NL/HealthyData/issues/239)). Each triple that uses the value can then be deleted, and inserted again with a value that follows the grammar, as above.

A row without a `valueListId` is used by no triple. The database owner can erase such an IRI or literal ([`erasing-values.md`](erasing-values.md)), and delete such a datatype IRI from `literalDatatypes`; PostgreSQL refuses to delete one that a literal still uses. HD writes one datatype IRI, that of `xsd:anyURI`; any other one was stored by SQL outside the API.

`tests/terms-outside-the-iri-rules.e2e-spec.ts` runs both queries, and compares the second with the rule of `src/domain/lexical/uri.ts`.
