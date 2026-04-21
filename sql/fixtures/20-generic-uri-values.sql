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
inserted_strings AS (
  INSERT INTO "dtString" ("value")
  SELECT "value"
  FROM uri_values
  ON CONFLICT ("value") DO NOTHING
  RETURNING "id", "value"
),
resolved_strings AS (
  SELECT "id", "value"
  FROM inserted_strings

  UNION

  SELECT ds."id", ds."value"
  FROM "dtString" ds
  INNER JOIN uri_values uv ON uv."value" = ds."value"
)
INSERT INTO "valueList" ("dataTypeId", "valueId")
SELECT 11, rs."id"
FROM resolved_strings rs
ON CONFLICT ("dataTypeId", "valueId") DO NOTHING;
