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
   * when the analysis exceeds its bound ({@link readAnalysisBound}).
   */
  readonly incremental: boolean;
  readonly reason?: string;
  readonly patterns: readonly ReadPattern[];
  /** The subjects of the shape triples: a change to their triples is a change to the shapes. */
  readonly shapeSubjects: ReadonlySet<string>;
}

class Unbounded extends Error {}

/** The units of work of {@link readAnalysisBound} that do not depend on the size of the shapes. */
export const READ_ANALYSIS_BASE_WORK = 100_000;
/** The units of work of {@link readAnalysisBound} for each shape triple. */
export const READ_ANALYSIS_WORK_PER_TRIPLE = 20;

/**
 * The bound on the work of {@link analyzeShapes} (#77), in units of work, for `shapeTriples` shape
 * triples: a base, and a share for each triple, so that larger shapes may take longer in proportion
 * to their size. Above it the analysis gives up, and the shapes validate in full. See
 * {@link analyzeShapes} for what a unit is.
 */
export function readAnalysisBound(shapeTriples: number): number {
  return READ_ANALYSIS_BASE_WORK + READ_ANALYSIS_WORK_PER_TRIPLE * shapeTriples;
}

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

/** A value of the shape triples, as a subject or an object, with the number that names it. */
interface Value {
  readonly id: number;
  readonly value: string;
  readonly literal: boolean;
}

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
 * malformed list does: the worker refuses both.
 *
 * It collects a shape once per node that it applies at, and counts its work in units, each of which
 * stands for a bounded amount of time and memory. Each path or path operand that it expands counts
 * one unit, and each RDF list that it walks one plus its nodes. Each step sequence that it builds
 * counts one plus its steps, and so does each read pattern that is new; a read pattern found again
 * comes from a step, a triple or a step sequence that is counted already. Each time that it
 * collects a shape at a node counts one when it has collected the shape there before, and otherwise
 * one plus the triples of the shape and the shapes that it is nested in. It names each value of
 * the shape triples and each sequence of steps by a number, and looks the objects of a subject up
 * by predicate, so that no key or lookup grows with the length of an IRI or a path, or with the
 * other triples of a subject. Above {@link readAnalysisBound} it gives up.
 */
export function analyzeShapes(shapeTriples: readonly CoreTriple[]): ReadModel {
  const ids = new Map<string, number>();
  /** The value that each number names: the first string of each value among the triples. */
  const values: string[] = [];
  const idOf = (value: string): number => {
    let id = ids.get(value);
    if (id === undefined) {
      id = values.length;
      ids.set(value, id);
      values.push(value);
    }
    return id;
  };
  const valueOf = (term: CoreTerm): Value => {
    const id = idOf(term.value);
    return { id, value: values[id] ?? term.value, literal: term.type === 'literal' };
  };
  /** The triples of each subject, and their objects by predicate, in the order of the triples. */
  const bySubject = new Map<number, CoreTriple[]>();
  const objectsBySubject = new Map<number, Map<number, Value[]>>();
  for (const triple of shapeTriples) {
    const subject = idOf(triple.subject.value);
    const predicate = idOf(triple.predicate.value);
    const triples = bySubject.get(subject);
    if (triples) triples.push(triple);
    else bySubject.set(subject, [triple]);
    let byPredicate = objectsBySubject.get(subject);
    if (!byPredicate) objectsBySubject.set(subject, (byPredicate = new Map()));
    const objects = byPredicate.get(predicate);
    if (objects) objects.push(valueOf(triple.object));
    else byPredicate.set(predicate, [valueOf(triple.object)]);
  }
  const shapeSubjects = new Set(shapeTriples.map((triple) => triple.subject.value));
  const terms = (subject: number, predicate: number): readonly Value[] =>
    objectsBySubject.get(subject)?.get(predicate) ?? [];
  const objects = (subject: number, predicates: readonly number[]) =>
    predicates.flatMap((predicate) => terms(subject, predicate));
  const named = (predicates: readonly string[]) => predicates.map(idOf);
  const FIRST = idOf(RDF_FIRST);
  const TYPE = idOf(RDF_TYPE);
  const typeReads = named(TYPE_READS);
  const nestedShapes = named(NESTED_SHAPES);
  const nestedLists = named(NESTED_LISTS);
  const qualifiedShapes = named(QUALIFIED_SHAPES);
  const pathParameters = named(PATHS);
  const referrerTargets = named(REFERRER_TARGETS);
  const unboundedSteps = named(UNBOUNDED_STEPS);

  const bound = readAnalysisBound(shapeTriples.length);
  let work = 0;
  /** Counts one unit of work plus `size`, and gives up above the bound. */
  const spend = (size: number) => {
    work += 1 + size;
    if (work > bound)
      throw new Unbounded(`the read analysis exceeds its bound of ${bound} units of work`);
  };

  const graph: ListGraph<Value> = {
    objects: (node, predicate) => terms(node.id, idOf(predicate)),
    isLiteral: (term) => term.literal,
  };
  /** The members of a list; the analysis gives up on a malformed one, which the worker refuses. */
  const list = (head: Value): Value[] => {
    const walk = walkList(head, graph);
    spend(walk.nodes.length);
    const defect = listDefect(walk);
    if (defect) {
      throw new Unbounded(defect.kind === 'cycle' ? 'cyclic RDF list' : 'malformed RDF list');
    }
    return listMembers(walk);
  };

  // A step is its predicate's number, doubled, plus one when it is inverse.
  const step = (predicate: number, inverse: boolean) => predicate * 2 + (inverse ? 1 : 0);
  /** A step sequence of a path, made of `parts`, counted before it is built. */
  const sequence = (...parts: (readonly number[])[]): number[] => {
    spend(parts.reduce((length, part) => length + part.length, 0));
    return parts.flat();
  };

  /** The step sequences of each path step operator, from its operand. */
  const operators: Record<StepOperator, (operand: Value, inverse: boolean) => number[][]> = {
    alternativePath: (operand, inverse) =>
      list(operand).flatMap((member) => branches(member, inverse)),
    inversePath: (operand, inverse) => branches(operand, !inverse),
    zeroOrOnePath: (operand, inverse) => [sequence(), ...branches(operand, inverse)],
  };
  const operatorsById = Object.entries(operators).map(
    ([operator, stepsOf]) => [idOf(SH + operator), stepsOf] as const,
  );
  /** The step sequences that a path can take; every alternative is one sequence. */
  const branches = (path: Value, inverse: boolean): number[][] => {
    spend(0);
    if (terms(path.id, FIRST).length > 0) {
      let result: number[][] = [[]];
      const members = list({ ...path, literal: false });
      for (const member of inverse ? [...members].reverse() : members) {
        const next = branches(member, inverse);
        result = result.flatMap((prefix) => next.map((branch) => sequence(prefix, branch)));
      }
      return result;
    }
    for (const [operator, stepsOf] of operatorsById) {
      const operand = terms(path.id, operator)[0];
      if (operand !== undefined) return stepsOf(operand, inverse);
    }
    if (unboundedSteps.some((parameter) => terms(path.id, parameter).length > 0)) {
      throw new Unbounded('a path of unbounded length');
    }
    return [sequence([step(path.id, inverse)])];
  };

  // A prefix, the steps from a focus node to the node that a shape applies at, is a number: 0 for
  // none, and each other by the prefix before its last step and that step.
  const prefixes = new Map<string, number>();
  const before: number[] = [0];
  const lastStep: number[] = [0];
  const lengths: number[] = [0];
  const extend = (prefix: number, next: number): number => {
    const key = `${prefix} ${next}`;
    let extended = prefixes.get(key);
    if (extended === undefined) {
      extended = before.length;
      prefixes.set(key, extended);
      before.push(prefix);
      lastStep.push(next);
      lengths.push((lengths[prefix] ?? 0) + 1);
    }
    return extended;
  };
  const pathSteps = new Map<number, PathStep>();
  const pathStep = (id: number): PathStep => {
    let known = pathSteps.get(id);
    if (known === undefined) {
      known = { predicate: values[Math.floor(id / 2)] ?? '', inverse: id % 2 === 1 };
      pathSteps.set(id, known);
    }
    return known;
  };
  const stepsOf = (prefix: number): PathStep[] => {
    const steps: PathStep[] = [];
    for (let at = prefix; at !== 0; at = before[at] ?? 0) steps.push(pathStep(lastStep[at] ?? 0));
    return steps.reverse();
  };

  const patterns = new Map<string, ReadPattern>();
  const add = (prefix: number, predicate: number | undefined, inverse: boolean) => {
    const key = `${prefix} ${inverse ? 1 : 0} ${predicate ?? ''}`;
    if (patterns.has(key)) return;
    spend(lengths[prefix] ?? 0);
    patterns.set(key, {
      steps: stepsOf(prefix),
      predicate: predicate === undefined ? undefined : values[predicate],
      inverse,
    });
  };
  const listMembersOf = (shape: number, predicates: readonly number[]) =>
    predicates.flatMap((predicate) => terms(shape, predicate).flatMap((head) => list(head)));

  /** The shapes collected, each with the prefix of the node that it applies at. */
  const collected = new Set<string>();
  /** The reads of a shape applied to the node that `prefix` reaches. Shapes are not recursive. */
  const collect = (shape: number, prefix: number, stack: ReadonlySet<number>) => {
    if (stack.has(shape)) throw new Unbounded('a recursive shape');
    // What a shape reads at a node follows from the shape and the steps to the node alone, so a
    // shape reached again at the same node, along another route or by another parameter, adds
    // nothing. Without this, such a shape at every level doubles the work per level.
    const node = `${shape} ${prefix}`;
    if (collected.has(node)) {
      spend(0);
      return;
    }
    collected.add(node);
    const constraints = bySubject.get(shape) ?? [];
    spend(constraints.length + stack.size);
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
    const hasClass = objects(shape, typeReads).length > 0;
    // Like sh:node, sh:property applies to the value nodes: the focus node of a node shape, the
    // path values of a property shape.
    const nested = [...objects(shape, nestedShapes), ...listMembersOf(shape, nestedLists)];
    const paths = objects(shape, pathParameters);
    if (paths.length === 0) {
      if (hasClass) add(prefix, TYPE, false);
      for (const member of nested) collect(member.id, prefix, inner);
    }
    // Since shacl-engine 1.1.3 a qualified value shape, like the nested shapes, applies to the
    // values themselves (below a value node, 1.1.2 applied it to the value node of the enclosing
    // context).
    const valueShapes = [...nested, ...objects(shape, qualifiedShapes)];
    for (const branch of paths.flatMap((path) => branches(path, false))) {
      let reached = prefix;
      for (const next of branch) {
        add(reached, Math.floor(next / 2), next % 2 === 1);
        reached = extend(reached, next);
      }
      if (hasClass) add(reached, TYPE, false);
      for (const member of valueShapes) collect(member.id, reached, inner);
    }
    // An object target reads the triples that point at the focus node.
    for (const predicate of objects(shape, referrerTargets)) add(prefix, predicate.id, true);
  };

  try {
    const roots = [...bySubject.entries()]
      .filter(([, triples]) =>
        triples.some(
          (t) =>
            (t.predicate.value === RDF_TYPE &&
              t.object.type === 'iri' &&
              (t.object.value === SH_NODE_SHAPE_URI || t.object.value === SH_PROPERTY_SHAPE_URI)) ||
            ROOT_PARAMETERS.includes(t.predicate.value),
        ),
      )
      .map(([subject]) => subject);
    add(0, undefined, false);
    for (const root of roots) collect(root, 0, new Set());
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
