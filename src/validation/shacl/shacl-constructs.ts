import { RDF_FIRST, RDF_REST, SHACL_NAMESPACE } from './shacl.constants';

/**
 * What validating a focus node reads of the dataset for a parameter, as the read analysis
 * (`analyzeShapes` in core-read-patterns.ts) models it. "The node" is the node that the shape
 * applies to: the focus node, or a value node of the shape around it.
 */
export type ConstructReads =
  /** A target that selects the focus node by its own triples or names it: it reads them. */
  | 'own triples'
  /** `sh:targetObjectsOf`: the triples with its predicate that point at the focus node. */
  | 'referrers'
  /** `sh:path`: each step of the path from the node; the value nodes are where it leads. */
  | 'path'
  /** A path operator, which the analysis follows as a step of the path. */
  | 'path step'
  /** A path operator that repeats without bound: the analysis gives up; writes validate in full. */
  | 'unbounded path step'
  /** All triples of the node: `sh:closed` and the constraints that compare the node's values. */
  | 'node triples'
  /** The `rdf:type` triples of the value nodes; `rdfs:subClassOf` is part of the shapes. */
  | 'types'
  /** A shape, applied to the value nodes, which reads what its own constraints read there. */
  | 'shape'
  /** A list of shapes, each applied to the value nodes. */
  | 'shape list'
  /** `sh:qualifiedValueShape`: a shape applied to the values of the path. */
  | 'qualified shape'
  /** `sh:qualifiedValueShapesDisjoint`: `true` compares each value with the sibling shapes. */
  | 'sibling shapes'
  /** Only the terms of the value nodes, or their number: what the path reads. */
  | 'values'
  /** Nothing: an annotation, a switch of the shape, or a setting of another parameter. */
  | 'nothing';

/** A SHACL Core parameter that the validator accepts. */
export interface Construct {
  /** What validating a focus node reads for it (see {@link ConstructReads}). */
  readonly reads: ConstructReads;
  /** Its value is an RDF list that the shape names; a path's lists belong to the path. */
  readonly list?: true;
  /** What the validator refuses of it, as `GET /validation/capabilities` lists it. */
  readonly refused?: readonly string[];
}

/**
 * The SHACL Core parameters that HD's validator accepts, by local name in the `sh:` namespace: the
 * one description of the supported constructs. The validation worker refuses any other `sh:`
 * predicate of a shape; `CoreDatasetRepository.readShapeTriples` takes a subject with one of them
 * as a shape, as the worker does; the read analysis models each by what it reads, and gives up on
 * a parameter it does not find here; `capabilities()` lists what is refused of them. A new
 * parameter needs a sample in `tests/validation/incremental-equivalence.spec.ts`, which checks that
 * incremental and full validation agree on a change of what it reads.
 */
export const SHACL_CORE_CONSTRUCTS = {
  // Targets.
  targetClass: { reads: 'own triples' },
  targetNode: { reads: 'own triples' },
  targetSubjectsOf: { reads: 'own triples' },
  targetObjectsOf: { reads: 'referrers' },
  // Shapes that apply to the value nodes, and the counts of the qualified ones.
  node: { reads: 'shape' },
  property: { reads: 'shape' },
  not: { reads: 'shape' },
  and: { reads: 'shape list', list: true },
  or: { reads: 'shape list', list: true },
  xone: { reads: 'shape list', list: true },
  qualifiedValueShape: { reads: 'qualified shape' },
  qualifiedMinCount: { reads: 'values' },
  qualifiedMaxCount: { reads: 'values' },
  qualifiedValueShapesDisjoint: {
    reads: 'sibling shapes',
    refused: ['sh:qualifiedValueShapesDisjoint true'],
  },
  // Constraints on the value nodes.
  class: { reads: 'types' },
  datatype: { reads: 'values' },
  nodeKind: { reads: 'values' },
  minCount: { reads: 'values' },
  maxCount: { reads: 'values' },
  minExclusive: { reads: 'values' },
  minInclusive: { reads: 'values' },
  maxExclusive: { reads: 'values' },
  maxInclusive: { reads: 'values' },
  minLength: { reads: 'values' },
  maxLength: { reads: 'values' },
  flags: { reads: 'values', refused: ['sh:flags other than i, m and s'] },
  pattern: {
    reads: 'values',
    refused: [
      'sh:pattern with a repeated part that holds a varying quantifier, more than 25 varying quantifiers, or lookbehind',
    ],
  },
  languageIn: {
    reads: 'values',
    list: true,
    refused: ['sh:languageIn tags with upper-case letters', 'sh:languageIn wildcard *'],
  },
  uniqueLang: { reads: 'values' },
  hasValue: {
    reads: 'values',
    refused: ['sh:hasValue with more than one value in a shape'],
  },
  in: { reads: 'values', list: true },
  // Constraints on the triples of the node.
  equals: {
    reads: 'node triples',
    refused: ['sh:equals with more than one value in a shape'],
  },
  disjoint: {
    reads: 'node triples',
    refused: ['sh:disjoint with more than one value in a shape'],
  },
  lessThan: {
    reads: 'node triples',
    refused: ['sh:lessThan with more than one value in a shape'],
  },
  lessThanOrEquals: {
    reads: 'node triples',
    refused: ['sh:lessThanOrEquals with more than one value in a shape'],
  },
  closed: { reads: 'node triples' },
  ignoredProperties: { reads: 'nothing', list: true },
  // Without a verdict of their own.
  deactivated: { reads: 'nothing' },
  severity: { reads: 'nothing' },
  message: { reads: 'nothing' },
  name: { reads: 'nothing' },
  description: { reads: 'nothing' },
  order: { reads: 'nothing' },
  group: { reads: 'nothing' },
  defaultValue: { reads: 'nothing' },
  // Paths.
  path: {
    reads: 'path',
    refused: [
      'property paths with an operator around another operator or a sequence, a sequence inside a sequence, or rdf:nil as the whole path',
    ],
  },
  inversePath: { reads: 'path step' },
  alternativePath: { reads: 'path step' },
  zeroOrOnePath: { reads: 'path step' },
  zeroOrMorePath: { reads: 'unbounded path step' },
  oneOrMorePath: { reads: 'unbounded path step' },
} as const satisfies Record<string, Construct>;

export type ShaclCoreParameter = keyof typeof SHACL_CORE_CONSTRUCTS;

/** The parameters of the description, by local name. */
export const SHACL_CORE_PARAMETERS = Object.keys(SHACL_CORE_CONSTRUCTS) as ShaclCoreParameter[];

/** The construct of a predicate, or nothing for one that is no supported SHACL parameter. */
export function constructOf(predicate: string): Construct | undefined {
  if (!predicate.startsWith(SHACL_NAMESPACE)) return undefined;
  const name = predicate.slice(SHACL_NAMESPACE.length);
  return Object.hasOwn(SHACL_CORE_CONSTRUCTS, name)
    ? SHACL_CORE_CONSTRUCTS[name as ShaclCoreParameter]
    : undefined;
}

/** The IRIs of the parameters whose construct matches. */
function parameters(matches: (construct: Construct) => boolean): string[] {
  return SHACL_CORE_PARAMETERS.filter((name) => matches(SHACL_CORE_CONSTRUCTS[name])).map(
    (name) => SHACL_NAMESPACE + name,
  );
}

/** The IRIs of the parameters that read one of `reads`. */
export function parametersThatRead(...reads: ConstructReads[]): string[] {
  return parameters((construct) => reads.includes(construct.reads));
}

/** The parameters whose value is an RDF list that the shapes name: `sh:in`, `sh:and`, … */
export const LIST_PARAMETERS: readonly string[] = parameters(
  (construct) => construct.list === true,
);
/** The path operators: `sh:inversePath`, `sh:alternativePath` and the repeated paths. */
export const PATH_OPERATORS: readonly string[] = parametersThatRead(
  'path step',
  'unbounded path step',
);
/** The parameters whose value is a shape: `sh:node`, `sh:property`, `sh:not`, the qualified one. */
export const SHAPE_REFERENCES: readonly string[] = parametersThatRead('shape', 'qualified shape');
/** The parameters whose value is a list of shapes: `sh:and`, `sh:or`, `sh:xone`. */
export const LOGICAL_PARAMETERS: readonly string[] = parametersThatRead('shape list');
/**
 * The predicates of the triples that make a node part of the structure of the shapes (a node of
 * their RDF lists and paths) and of those that extend that structure from it.
 */
export const STRUCTURE_PREDICATES: readonly string[] = [
  SHACL_NAMESPACE + 'path',
  ...LIST_PARAMETERS,
  RDF_FIRST,
  RDF_REST,
  ...PATH_OPERATORS,
];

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

/**
 * What the validator refuses, as `GET /validation/capabilities` lists it under `unsupported`: the
 * extensions, imports and recursive shapes, then what it refuses of the supported parameters.
 */
export const UNSUPPORTED_CONSTRUCTS: readonly string[] = [
  'SHACL-SPARQL',
  'SHACL-JS',
  'SHACL-AF',
  'network imports',
  'recursive shapes',
  ...Object.values<Construct>(SHACL_CORE_CONSTRUCTS).flatMap(
    (construct) => construct.refused ?? [],
  ),
];
