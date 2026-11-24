/**
 * The SHACL Core parameters HD's validator accepts, by local name in the `sh:` namespace. The
 * validation worker (core-worker-source.ts) refuses any other `sh:` predicate of a shape, and
 * `CoreDatasetRepository.readShapeTriples` takes a subject with one of them as a shape, as the
 * worker does.
 */
export const SHACL_CORE_PARAMETERS: readonly string[] = (
  'targetClass targetNode targetSubjectsOf targetObjectsOf path property class datatype nodeKind minCount maxCount ' +
  'minExclusive minInclusive maxExclusive maxInclusive minLength maxLength pattern flags languageIn uniqueLang equals ' +
  'disjoint lessThan lessThanOrEquals not and or xone node qualifiedValueShape qualifiedMinCount qualifiedMaxCount ' +
  'qualifiedValueShapesDisjoint closed ignoredProperties hasValue in deactivated severity message name description order ' +
  'group defaultValue inversePath alternativePath zeroOrMorePath oneOrMorePath zeroOrOnePath'
).split(' ');
