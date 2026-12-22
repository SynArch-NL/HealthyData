import type { CoreTerm, CoreTriple } from './core-dataset';
import { listDefect, listMembers, walkList, type ListGraph } from './rdf-list';
import {
  constructOf,
  parametersThatRead,
  type SHACL_CORE_CONSTRUCTS,
  type ShaclCoreParameter,
} from './shacl-constructs';
import {
  OWL_IMPORTS,
  RDF_FIRST,
  RDF_REST,
  RDF_TYPE,
  RDFS_SUBCLASS_OF,
  SH_NODE_SHAPE_URI,
  SH_PROPERTY_SHAPE_URI,
  SHACL_NAMESPACE,
} from './shacl.constants';

/**
 * One step of a SHACL path: from a node to the objects (forward) or subjects (inverse) of a
 * predicate.
 */
export interface PathStep {
  readonly predicate: string;
  readonly inverse: boolean;
}

/**
 * A read of the validation from a focus node: after `steps`, it reads the triples of the node
 * reached, with `predicate` (`undefined`: any predicate) as subject, or as object when `inverse`.
 */
export interface ReadPattern {
  readonly steps: readonly PathStep[];
  readonly predicate: string | undefined;
  readonly inverse: boolean;
}

/** What validating a focus node can read, derived from the shapes (see {@link analyzeShapes}). */
export interface ReadModel {
  /**
   * False when a shape can read without bound or uses a construct the analysis does not cover, or
   * when the analysis exceeds its bound ({@link READ_ANALYSIS_MAX_WORK}).
   */
  readonly incremental: boolean;
  readonly reason?: string;
  readonly patterns: readonly ReadPattern[];
  /** The subjects of the shape triples: a change to their triples is a change to the shapes. */
  readonly shapeSubjects: ReadonlySet<string>;
}

class Unbounded extends Error {}

/**
 * The most work that {@link analyzeShapes} does before it gives up and the shapes validate in full
 * (#77). Each step sequence and read pattern that it builds counts one unit plus its path steps.
 * Each time it collects a shape at a node counts one unit plus the path steps to the node, the
 * triples of the shape and the shapes that it is nested in.
 */
export const READ_ANALYSIS_MAX_WORK = 100_000;

/** The path operators that the analysis follows as a step: those the description reads as one. */
type StepOperator = {
  [Name in ShaclCoreParameter]: (typeof SHACL_CORE_CONSTRUCTS)[Name]['reads'] extends 'path step'
    ? Name
    : never;
}[ShaclCoreParameter];

const SH = SHACL_NAMESPACE;
const iris = (...names: string[]) => names.map((name) => SH + name);
/** The parameters that make their subject a shape for the analysis, besides the shape classes. */
const ROOT_PARAMETERS = [
  ...parametersThatRead('own triples', 'referrers'),
  ...iris('property', 'path'),
];
const NODE_READS = new Set(parametersThatRead('node triples'));
const TYPE_READS = parametersThatRead('types');
const NESTED_SHAPES = parametersThatRead('shape');
const NESTED_LISTS = parametersThatRead('shape list');
const QUALIFIED_SHAPES = parametersThatRead('qualified shape');
const PATHS = parametersThatRead('path');
const REFERRER_TARGETS = parametersThatRead('referrers');
const UNBOUNDED_STEPS = parametersThatRead('unbounded path step');

/**
 * Derives from the shape triples (the shapes, their lists and paths, and the `rdfs:subClassOf`
 * ontology, as the validation worker compiles them) every read that validating a focus node can
 * make, by what the description of the supported constructs (shacl-constructs.ts) says each
 * parameter reads. Each property shape reads its path step by step and then whatever its value
 * constraints read at the value nodes: `sh:class` the `rdf:type`, nested shapes their own reads. A
 * focus node always reads its own triples, which covers its targets, `sh:closed` and the pair
 * constraints. A nested shape reads only what its constraints read at the node it applies to,
 * since targets do not apply there: all of that node's triples only for `sh:closed` and the pair
 * constraints, so a change to a node that is checked only with `sh:class` affects its referrers
 * only through `rdf:type`. The term kind of a node does not depend on its own triples: the worker
 * turns only the RDF lists and paths of the shapes into blank nodes, and those are part of the
 * shape triples. A SHACL parameter that the description does not have ends the analysis, as a
 * malformed list does: the worker refuses both. It collects a shape once per node that it applies
 * at, and gives up when its work exceeds {@link READ_ANALYSIS_MAX_WORK}.
 */
export function analyzeShapes(shapeTriples: readonly CoreTriple[]): ReadModel {
  const bySubject = new Map<string, CoreTriple[]>();
  for (const triple of shapeTriples) {
    const list = bySubject.get(triple.subject.value);
    if (list) list.push(triple);
    else bySubject.set(triple.subject.value, [triple]);
  }
  const shapeSubjects = new Set(bySubject.keys());
  const terms = (subject: string, predicate: string): CoreTerm[] =>
    (bySubject.get(subject) ?? [])
      .filter((t) => t.predicate.value === predicate)
      .map((t) => t.object);
  const objects = (subject: string, ...predicates: string[]) =>
    predicates.flatMap((predicate) => terms(subject, predicate).map((term) => term.value));
  const graph: ListGraph<CoreTerm> = {
    objects: (node, predicate) => terms(node.value, predicate),
    isLiteral: (term) => term.type === 'literal',
  };
  /** The members of a list; the analysis gives up on a malformed one, which the worker refuses. */
  const list = (head: CoreTerm): string[] => {
    const walk = walkList(head, graph);
    const defect = listDefect(walk);
    if (defect) {
      throw new Unbounded(defect.kind === 'cycle' ? 'cyclic RDF list' : 'malformed RDF list');
    }
    return listMembers(walk).map((member) => member.value);
  };
  const listOf = (node: string) => list({ type: 'iri', value: node });

  let work = 0;
  /** Counts one unit of work plus `size`, and gives up above the bound. */
  const spend = (size: number) => {
    work += 1 + size;
    if (work > READ_ANALYSIS_MAX_WORK)
      throw new Unbounded(
        `the read analysis exceeds its bound of ${READ_ANALYSIS_MAX_WORK} units of work`,
      );
  };
  /** A step sequence of a path, made of `parts`, counted before it is built. */
  const sequence = (...parts: (readonly PathStep[])[]): PathStep[] => {
    spend(parts.reduce((length, part) => length + part.length, 0));
    return parts.flat();
  };

  /** The step sequences of each path step operator, from its operand. */
  const steps: Record<StepOperator, (operand: CoreTerm, inverse: boolean) => PathStep[][]> = {
    alternativePath: (operand, inverse) =>
      list(operand).flatMap((member) => branches(member, inverse)),
    inversePath: (operand, inverse) => branches(operand.value, !inverse),
    zeroOrOnePath: (operand, inverse) => [sequence(), ...branches(operand.value, inverse)],
  };
  /** The step sequences that a path can take; every alternative is one sequence. */
  const branches = (path: string, inverse: boolean): PathStep[][] => {
    const definitions = bySubject.get(path) ?? [];
    if (definitions.some((t) => t.predicate.value === RDF_FIRST)) {
      let result: PathStep[][] = [[]];
      const members = listOf(path);
      for (const member of inverse ? [...members].reverse() : members) {
        const next = branches(member, inverse);
        result = result.flatMap((prefix) => next.map((branch) => sequence(prefix, branch)));
      }
      return result;
    }
    for (const [operator, stepsOf] of Object.entries(steps)) {
      const operand = definitions.find((t) => t.predicate.value === SH + operator)?.object;
      if (operand !== undefined) return stepsOf(operand, inverse);
    }
    if (definitions.some((t) => UNBOUNDED_STEPS.includes(t.predicate.value))) {
      throw new Unbounded('a path of unbounded length');
    }
    return [sequence([{ predicate: path, inverse }])];
  };

  const patterns = new Map<string, ReadPattern>();
  const add = (steps: readonly PathStep[], predicate: string | undefined, inverse: boolean) => {
    spend(steps.length);
    const pattern = { steps: [...steps], predicate, inverse };
    patterns.set(JSON.stringify(pattern), pattern);
  };
  const listMembersOf = (shape: string, predicates: readonly string[]) =>
    predicates.flatMap((predicate) => terms(shape, predicate).flatMap((head) => list(head)));

  /** The shapes collected, each with the steps to the node that it applies at. */
  const collected = new Set<string>();
  /** The reads of a shape applied to the node that `prefix` reaches. Shapes are not recursive. */
  const collect = (shape: string, prefix: readonly PathStep[], stack: ReadonlySet<string>) => {
    if (stack.has(shape)) throw new Unbounded('a recursive shape');
    const constraints = bySubject.get(shape) ?? [];
    spend(prefix.length + constraints.length + stack.size);
    // What a shape reads at a node follows from the shape and the steps to the node alone, so a
    // shape reached again at the same node, along another route or by another parameter, adds
    // nothing. Without this, such a shape at every level doubles the work per level.
    const node = JSON.stringify([shape, prefix]);
    if (collected.has(node)) return;
    collected.add(node);
    const inner = new Set([...stack, shape]);
    for (const triple of constraints) {
      const predicate = triple.predicate.value;
      if (!predicate.startsWith(SH)) continue;
      const construct = constructOf(predicate);
      if (construct === undefined) throw new Unbounded('an unknown SHACL construct');
      // false counts every qualified value, as without the parameter; true compares each value with
      // the sibling shapes, which the analysis does not model (the worker refuses it while ADR 0004
      // stands).
      if (construct.reads === 'sibling shapes' && ['true', '1'].includes(triple.object.value))
        throw new Unbounded('sh:' + predicate.slice(SH.length));
      // Apart from the paths below and the rdf:type of sh:class, these are the only constraints
      // that read triples of the node the shape applies to; the others look only at the value
      // node's term.
      if (NODE_READS.has(predicate)) add(prefix, undefined, false);
    }
    const hasClass = objects(shape, ...TYPE_READS).length > 0;
    // Like sh:node, sh:property applies to the value nodes: the focus node of a node shape, the
    // path values of a property shape.
    const nested = [...objects(shape, ...NESTED_SHAPES), ...listMembersOf(shape, NESTED_LISTS)];
    const paths = objects(shape, ...PATHS);
    if (paths.length === 0) {
      if (hasClass) add(prefix, RDF_TYPE, false);
      for (const member of nested) collect(member, prefix, inner);
    }
    for (const branch of paths.flatMap((path) => branches(path, false))) {
      branch.forEach((step, index) =>
        add([...prefix, ...branch.slice(0, index)], step.predicate, step.inverse),
      );
      const values = [...prefix, ...branch];
      if (hasClass) add(values, RDF_TYPE, false);
      // Since shacl-engine 1.1.3 a qualified value shape, like the nested shapes, applies to the
      // values themselves (below a value node, 1.1.2 applied it to the value node of the enclosing
      // context).
      for (const member of [...nested, ...objects(shape, ...QUALIFIED_SHAPES)])
        collect(member, values, inner);
    }
    // An object target reads the triples that point at the focus node.
    for (const predicate of objects(shape, ...REFERRER_TARGETS)) add(prefix, predicate, true);
  };

  try {
    const roots = [...bySubject.keys()].filter((subject) =>
      (bySubject.get(subject) ?? []).some(
        (t) =>
          (t.predicate.value === RDF_TYPE &&
            t.object.type === 'iri' &&
            (t.object.value === SH_NODE_SHAPE_URI || t.object.value === SH_PROPERTY_SHAPE_URI)) ||
          ROOT_PARAMETERS.includes(t.predicate.value),
      ),
    );
    add([], undefined, false);
    for (const root of roots) collect(root, [], new Set());
  } catch (error) {
    if (error instanceof Unbounded) {
      return { incremental: false, reason: error.message, patterns: [], shapeSubjects };
    }
    throw error;
  }
  return { incremental: true, patterns: [...patterns.values()], shapeSubjects };
}

/**
 * The lexical half of the `shapes:write` rule (ADR 0001): a triple with a SHACL term as subject,
 * predicate or IRI object touches the shapes. The other half looks at what the subjects already are
 * in the store (`CoreDatasetRepository.touchesStoredShapes`): a triple without a SHACL term can
 * still change a shape, for example a member of the list of `sh:in`. Unlike {@link isShapeChange},
 * an RDF list, `rdfs:subClassOf` or `owl:imports` in itself is not a shape change: those occur in
 * data too.
 */
export function containsShapeTriples(triples: readonly CoreTriple[]): boolean {
  return triples.some(
    (triple) =>
      triple.subject.value.startsWith(SH) ||
      triple.predicate.value.startsWith(SH) ||
      (triple.object.type === 'iri' && triple.object.value.startsWith(SH)),
  );
}

/**
 * Subjects that a change shows to be RDF list nodes: those of its `rdf:first` and `rdf:rest`
 * triples.
 */
export function listNodeSubjects(triples: readonly CoreTriple[]): string[] {
  return [
    ...new Set(
      triples
        .filter(
          (triple) => triple.predicate.value === RDF_FIRST || triple.predicate.value === RDF_REST,
        )
        .map((triple) => triple.subject.value),
    ),
  ];
}

/**
 * Whether a changed triple changes the shapes or their ontology, so that only a full validation
 * can judge the write: SHACL terms, RDF lists, `rdfs:subClassOf`, `owl:imports`, or a triple with a
 * subject of the shape triples as subject or predicate (the worker refuses a node of the shapes'
 * lists and paths as a predicate, and only a full validation sees every predicate).
 */
export function isShapeChange(triple: CoreTriple, model: ReadModel): boolean {
  const predicate = triple.predicate.value;
  return (
    predicate.startsWith(SH) ||
    (triple.object.type === 'iri' && triple.object.value.startsWith(SH)) ||
    predicate === RDF_FIRST ||
    predicate === RDF_REST ||
    predicate === RDFS_SUBCLASS_OF ||
    predicate === OWL_IMPORTS ||
    model.shapeSubjects.has(triple.subject.value) ||
    model.shapeSubjects.has(predicate)
  );
}
