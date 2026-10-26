WITH uri_values("value") AS (
  VALUES
    ('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'),
    ('https://example.org/classes/Observation'),
    ('https://example.org/classes/GenericResource'),
    ('https://example.org/predicates/status'),
    ('https://example.org/predicates/flag'),
    ('https://example.org/predicates/relatedTo'),
    ('https://example.org/predicates/label'),
    ('https://example.org/resources/observation-1'),
    ('https://example.org/resources/observation-2'),
    ('https://example.org/resources/resource-1')
),
inserted_iris AS (
  INSERT INTO "dtIri" ("value")
  SELECT "value"
  FROM uri_values
  ON CONFLICT DO NOTHING
  RETURNING "id", "value"
),
resolved_iris AS (
  SELECT "id", "value"
  FROM inserted_iris

  UNION

  SELECT di."id", di."value"
  FROM "dtIri" di
  INNER JOIN uri_values uv ON uv."value" = di."value"
)
INSERT INTO "valueList" ("dataTypeId", "valueId")
SELECT 14, ri."id"
FROM resolved_iris ri
ON CONFLICT ("dataTypeId", "valueId") DO NOTHING;
