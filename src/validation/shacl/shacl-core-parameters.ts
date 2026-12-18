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

/**
 * SHACL predicates of extensions HD does not support (SHACL-SPARQL, SHACL-JS, SHACL-AF). The worker
 * takes their subject as a shape too, and then refuses the shapes graph; so does
 * `readShapeTriples`, so that such a shape, written outside the API, is not left out.
 */
export const SHACL_EXTENSION_ROOTS: readonly string[] = [
  'sparql',
  'js',
  'rule',
  'target',
  'expression',
  'values',
];

/**
 * SHACL classes whose instances the worker refuses wherever they are stored, as it refuses any
 * `owl:imports` triple. `readShapeTriples` returns their subjects' triples, so that a store the
 * validator refuses shows why.
 */
export const SHACL_REFUSED_CLASSES: readonly string[] = [
  'ConstraintComponent',
  'JSConstraint',
  'SPARQLConstraint',
  'SPARQLTarget',
];
