INSERT INTO "dataTypes" ("id", "value") VALUES
  (1, 'dtShort'),
  (2, 'dtInt'),
  (3, 'dtLong'),
  (4, 'dtDecimal'),
  (5, 'dtInteger'),
  (6, 'dtFloat'),
  (7, 'dtDouble'),
  (8, 'dtDate'),
  (9, 'dtTime'),
  (10, 'dtDateTime'),
  (11, 'dtString'),
  (12, 'dtBoolean'),
  (13, 'dtBinary'),
  (14, 'dtIri'),
  (15, 'dtTypedLiteral'),
  (16, 'dtLangString')
ON CONFLICT ("id") DO UPDATE
SET "value" = EXCLUDED."value";
