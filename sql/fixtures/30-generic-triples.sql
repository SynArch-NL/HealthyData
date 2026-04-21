WITH string_literals("value") AS (
  VALUES
    ('final'),
    ('draft'),
    ('Generic Resource 1')
),
inserted_strings AS (
  INSERT INTO "dtString" ("value")
  SELECT "value"
  FROM string_literals
  ON CONFLICT ("value") DO NOTHING
  RETURNING "id", "value"
),
resolved_strings AS (
  SELECT "id", "value"
  FROM inserted_strings

  UNION

  SELECT ds."id", ds."value"
  FROM "dtString" ds
  INNER JOIN string_literals sl ON sl."value" = ds."value"
)
INSERT INTO "valueList" ("dataTypeId", "valueId")
SELECT 11, rs."id"
FROM resolved_strings rs
ON CONFLICT ("dataTypeId", "valueId") DO NOTHING;

WITH boolean_literals("value") AS (
  VALUES
    (TRUE)
),
inserted_booleans AS (
  INSERT INTO "dtBoolean" ("value")
  SELECT "value"
  FROM boolean_literals
  ON CONFLICT ("value") DO NOTHING
  RETURNING "id", "value"
),
resolved_booleans AS (
  SELECT "id", "value"
  FROM inserted_booleans

  UNION

  SELECT db."id", db."value"
  FROM "dtBoolean" db
  INNER JOIN boolean_literals bl ON bl."value" = db."value"
)
INSERT INTO "valueList" ("dataTypeId", "valueId")
SELECT 12, rb."id"
FROM resolved_booleans rb
ON CONFLICT ("dataTypeId", "valueId") DO NOTHING;

WITH ids AS (
  SELECT
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'https://example.org/resources/observation-1') AS observation_1,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'https://example.org/resources/observation-2') AS observation_2,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'https://example.org/resources/resource-1') AS resource_1,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type') AS rdf_type,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'https://example.org/predicates/status') AS status,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'https://example.org/predicates/flag') AS flag,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'https://example.org/predicates/relatedTo') AS related_to,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'https://example.org/predicates/label') AS label,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'https://example.org/classes/Observation') AS class_observation,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'https://example.org/classes/GenericResource') AS class_generic_resource,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'final') AS final_status,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'draft') AS draft_status,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtString" ds ON ds."id" = vl."valueId"
     WHERE vl."dataTypeId" = 11 AND ds."value" = 'Generic Resource 1') AS generic_resource_label,
    (SELECT vl."id"
     FROM "valueList" vl
     INNER JOIN "dtBoolean" db ON db."id" = vl."valueId"
     WHERE vl."dataTypeId" = 12 AND db."value" = TRUE) AS bool_true
)
INSERT INTO "Triples" ("subjectId", "predicateId", "objectId")
SELECT triple_rows.subject_id, triple_rows.predicate_id, triple_rows.object_id
FROM ids
CROSS JOIN LATERAL (
  VALUES
    (ids.observation_1, ids.rdf_type, ids.class_observation),
    (ids.observation_1, ids.status, ids.final_status),
    (ids.observation_1, ids.flag, ids.bool_true),
    (ids.observation_1, ids.related_to, ids.resource_1),
    (ids.observation_2, ids.rdf_type, ids.class_observation),
    (ids.observation_2, ids.status, ids.draft_status),
    (ids.resource_1, ids.rdf_type, ids.class_generic_resource),
    (ids.resource_1, ids.label, ids.generic_resource_label)
) AS triple_rows(subject_id, predicate_id, object_id)
WHERE triple_rows.subject_id IS NOT NULL
  AND triple_rows.predicate_id IS NOT NULL
  AND triple_rows.object_id IS NOT NULL
ON CONFLICT ("subjectId", "predicateId", "objectId") DO NOTHING;
