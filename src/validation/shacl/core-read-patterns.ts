import type { CoreTriple } from './core-dataset';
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
import { type ReadonlyValueSet, ValueSet } from './value-set';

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
  readonly shapeSubjects: ReadonlyValueSet;
}

class Unbounded extends Error {}

/** The units of work of {@link readAnalysisBound} that do not depend on the size of the shapes. */
export const READ_ANALYSIS_BASE_WORK = 100_000;
/** The units of work of {@link readAnalysisBound} for each shape triple. */
export const READ_ANALYSIS_WORK_PER_TRIPLE = 20;
/**
 * The largest {@link readAnalysisBound} (#310): the bound for 250,000 shape triples, the default
 * of `SHACL_MAX_DATA_TRIPLES`. Shapes of more triples get no larger bound, so that whatever the
 * setting, the work that the analysis counts takes no more time and memory than at the default,
 * and the maps and sets whose entries it counts stay below the largest size of a JavaScript `Map`
 * or `Set` (2^24 entries).
 */
export const READ_ANALYSIS_MAX_WORK =
  READ_ANALYSIS_BASE_WORK + READ_ANALYSIS_WORK_PER_TRIPLE * 250_000;

/** Why the analysis gave up when it ran out of the stack or of the size of a set (#310). */
export const READ_ANALYSIS_EXHAUSTED =
  'the read analysis ran out of stack or of the largest size of a set';

/**
 * The bound on the work of {@link analyzeShapes} (#77), in units of work, for `shapeTriples` shape
 * triples: a base, and a share for each triple, so that larger shapes may take longer in proportion
 * to their size, up to {@link READ_ANALYSIS_MAX_WORK}. Above it the analysis gives up, and the
 * shapes validate in full. See {@link analyzeShapes} for what a unit is.
 */
export function readAnalysisBound(shapeTriples: number): number {
  return Math.min(
    READ_ANALYSIS_BASE_WORK + READ_ANALYSIS_WORK_PER_TRIPLE * shapeTriples,
    READ_ANALYSIS_MAX_WORK,
  );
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

/** The predicates whose objects the analysis looks up, each with the number that it gives it. */
const LOOKUPS = new Map<string, number>();
const lookUp = (predicate: string): number => {
  const number = LOOKUPS.get(predicate) ?? LOOKUPS.size;
  LOOKUPS.set(predicate, number);
  return number;
};
const FIRST = lookUp(RDF_FIRST);
// The walk of a list (rdf-list.ts) looks up rdf:rest as well, and a path its step operators.
for (const predicate of [RDF_REST, ...parametersThatRead('path step')]) lookUp(predicate);
const TYPE_READS = parametersThatRead('types').map(lookUp);
const NESTED_SHAPES = parametersThatRead('shape').map(lookUp);
const NESTED_LISTS = parametersThatRead('shape list').map(lookUp);
const QUALIFIED_SHAPES = parametersThatRead('qualified shape').map(lookUp);
const PATHS = parametersThatRead('path').map(lookUp);
const REFERRER_TARGETS = parametersThatRead('referrers').map(lookUp);
const UNBOUNDED_STEPS = parametersThatRead('unbounded path step').map(lookUp);

/**
 * A value that the analysis can follow: an object of a predicate that it looks up. It gets its
 * number, `id`, when the analysis first follows it.
 */
interface Value {
  readonly value: string;
  readonly literal: boolean;
  id?: number;
}

/** What a shape reads from the node that it applies at: the same at every node. */
interface ShapeReads {
  /** The node that the analysis first collected it at, by its prefix. */
  readonly first: number;
  /** The other nodes that it has collected it at; most shapes have none. */
  others: Set<number> | undefined;
  /** Whether it reads all triples of the node. */
  readonly node: boolean;
  /** The step sequences to its value nodes. A shape without a path has one, without steps. */
  readonly sequences: readonly (readonly number[])[];
  /** Whether it reads the `rdf:type` of its value nodes. */
  readonly types: boolean;
  /** The shapes that apply at its value nodes. */
  readonly valueShapes: readonly number[];
  /** The predicates of its object targets. */
  readonly referrers: readonly number[];
  /** The units of work of collecting it at each node after the first. */
  readonly units: number;
}

// Shared by the shapes that have none, so that a shape without any of these takes little memory.
const NONE: readonly number[] = [];
/** The one step sequence, without steps, of a shape without a path. */
const NO_PATH: readonly (readonly number[])[] = [NONE];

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
 * It collects a shape once per node that it applies at, and counts its work in units. Each path or
 * path operand that it expands counts one unit, and each RDF list that it walks one plus its nodes.
 * Each step sequence that it builds counts one plus its steps, and so does each read pattern that
 * is new; a read pattern found again comes from a step, a triple or a step sequence that is counted
 * already. What a shape reads from its node is the same at every node, so the analysis works that
 * out once, when it first collects the shape: that counts one plus the triples of the shape and the
 * shapes that it is nested in, besides its lists and paths. Collecting it at another node counts
 * one for each of its step sequences plus their steps, and one for each of its object targets, and
 * at least one; collecting it again at the same node counts one. So the triples, lists and paths of
 * a shape that others share count once, not at each node that it applies at (#309). Above
 * {@link readAnalysisBound} it gives up.
 *
 * It numbers the subjects of the shape triples, and any other value when it first follows it: a
 * shape, a path or list node, or a predicate that a path or a target names. A value that it does
 * not follow, such as a member of `sh:in` or the value of `sh:hasValue`, gets no number. A step
 * sequence is a number too, and the objects of a subject are kept by predicate, for the predicates
 * that the analysis looks up. Its maps and sets are keyed by these numbers, or by a value of at
 * most `VALUE_KEY_MAX_LENGTH` characters or the digest of a longer one (value-set.ts): numbering a
 * value takes time in proportion to its length, once for each triple that holds it, and every unit
 * then stands for a bounded amount of time and memory, whatever the length of a value or the
 * number of triples of a subject.
 */
export function analyzeShapes(shapeTriples: readonly CoreTriple[]): ReadModel {
  // The subjects, numbered in the order of the triples, with their triples and, by predicate, the
  // objects that the analysis can look up.
  const shapeSubjects = new ValueSet();
  const triplesOf: CoreTriple[][] = [];
  const objectsOf: Value[][][] = [];
  for (const triple of shapeTriples) {
    const subject = shapeSubjects.add(triple.subject.value);
    (triplesOf[subject] ??= []).push(triple);
    const predicate = LOOKUPS.get(triple.predicate.value);
    if (predicate !== undefined)
      ((objectsOf[subject] ??= [])[predicate] ??= []).push({
        value: triple.object.value,
        literal: triple.object.type === 'literal',
      });
  }
  // A value that the analysis follows and that is no subject gets a number after the subjects.
  const subjects = shapeSubjects.size;
  const others = new ValueSet();
  const numberOf = (value: string) => shapeSubjects.find(value) ?? subjects + others.add(value);
  const idOf = (node: Value): number => (node.id ??= numberOf(node.value));
  const valueOf = (id: number): string =>
    (id < subjects ? shapeSubjects.at(id) : others.at(id - subjects)) ?? '';
  const terms = (subject: number, predicate: number | undefined): readonly Value[] =>
    (predicate === undefined ? undefined : objectsOf[subject]?.[predicate]) ?? [];
  const objects = (subject: number, predicates: readonly number[]) =>
    predicates.flatMap((predicate) => terms(subject, predicate));
  const TYPE = numberOf(RDF_TYPE);

  const bound = readAnalysisBound(shapeTriples.length);
  let work = 0;
  /** Counts one unit of work plus `size`, and gives up above the bound. */
  const spend = (size: number) => {
    work += 1 + size;
    if (work > bound)
      throw new Unbounded(`the read analysis exceeds its bound of ${bound} units of work`);
  };

  const graph: ListGraph<Value> = {
    objects: (node, predicate) => terms(idOf(node), LOOKUPS.get(predicate)),
    isLiteral: (term) => term.literal,
    key: idOf,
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
  const operatorsByPredicate = Object.entries(operators).map(
    ([operator, stepsOf]) => [LOOKUPS.get(SH + operator), stepsOf] as const,
  );
  /** The step sequences that a path can take; every alternative is one sequence. */
  const branches = (path: Value, inverse: boolean): number[][] => {
    spend(0);
    const id = idOf(path);
    if (terms(id, FIRST).length > 0) {
      let result: number[][] = [[]];
      const members = list({ ...path, literal: false });
      for (const member of inverse ? [...members].reverse() : members) {
        const next = branches(member, inverse);
        result = result.flatMap((prefix) => next.map((branch) => sequence(prefix, branch)));
      }
      return result;
    }
    for (const [operator, stepsOf] of operatorsByPredicate) {
      const operand = terms(id, operator)[0];
      if (operand !== undefined) return stepsOf(operand, inverse);
    }
    if (UNBOUNDED_STEPS.some((parameter) => terms(id, parameter).length > 0)) {
      throw new Unbounded('a path of unbounded length');
    }
    return [sequence([step(id, inverse)])];
  };

  // A prefix, the steps from a focus node to the node that a shape applies at, is a number: 0 for
  // none, and each other by the prefix before its last step and that step. `extended` has it by
  // that step and then by that prefix: a map keyed by numbers takes less than one keyed by text.
  const extended: Map<number, number>[] = [];
  const before: number[] = [0];
  const lastStep: number[] = [0];
  const lengths: number[] = [0];
  const pathSteps = new Map<number, PathStep>();
  const pathStep = (id: number): PathStep => {
    let known = pathSteps.get(id);
    if (known === undefined) {
      known = { predicate: valueOf(Math.floor(id / 2)), inverse: id % 2 === 1 };
      pathSteps.set(id, known);
    }
    return known;
  };
  const stepsOf = (prefix: number): PathStep[] => {
    // Made at its length: an array that grows keeps room for more steps than most prefixes have.
    const steps = new Array<PathStep>(lengths[prefix] ?? 0);
    for (let at = prefix, left = steps.length; left > 0; at = before[at] ?? 0)
      steps[--left] = pathStep(lastStep[at] ?? 0);
    return steps;
  };

  const patterns = new Map<string, ReadPattern>();
  const add = (prefix: number, predicate: number | undefined, inverse: boolean) => {
    const key = `${prefix} ${inverse ? 1 : 0} ${predicate ?? ''}`;
    if (patterns.has(key)) return;
    spend(lengths[prefix] ?? 0);
    patterns.set(key, {
      steps: stepsOf(prefix),
      predicate: predicate === undefined ? undefined : valueOf(predicate),
      inverse,
    });
  };
  /** The prefix that a step after `prefix` makes. Making it adds the read of that step. */
  const extend = (prefix: number, next: number): number => {
    const byPrefix = (extended[next] ??= new Map());
    let reached = byPrefix.get(prefix);
    if (reached === undefined) {
      add(prefix, Math.floor(next / 2), next % 2 === 1);
      reached = before.length;
      byPrefix.set(prefix, reached);
      before.push(prefix);
      lastStep.push(next);
      lengths.push((lengths[prefix] ?? 0) + 1);
    }
    return reached;
  };
  const listMembersOf = (shape: number, predicates: readonly number[]) =>
    predicates.flatMap((predicate) => terms(shape, predicate).flatMap((head) => list(head)));

  const numbers = (values: readonly Value[]) => (values.length === 0 ? NONE : values.map(idOf));

  /** The shapes that are being collected for the first time, each nested in the one before. */
  const open = new Set<number>();
  /** Works out what a shape reads from the node that it applies at. */
  const workOut = (shape: number, first: number): ShapeReads => {
    const constraints = triplesOf[shape] ?? [];
    // The shapes around it count so that a chain of nested shapes ends in the bound before it
    // exhausts the stack.
    spend(constraints.length + open.size);
    let node = false;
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
      node ||= NODE_READS.has(predicate);
    }
    // Like sh:node, sh:property applies to the value nodes: the focus node of a node shape, the
    // path values of a property shape.
    const nested = [...objects(shape, NESTED_SHAPES), ...listMembersOf(shape, NESTED_LISTS)];
    const paths = objects(shape, PATHS);
    const sequences = paths.length === 0 ? NO_PATH : paths.flatMap((path) => branches(path, false));
    // Since shacl-engine 1.1.3 a qualified value shape, like the nested shapes, applies to the
    // values themselves (below a value node, 1.1.2 applied it to the value node of the enclosing
    // context). Without a path it applies nowhere.
    const valueShapes =
      paths.length === 0 ? nested : [...nested, ...objects(shape, QUALIFIED_SHAPES)];
    const referrers = numbers(objects(shape, REFERRER_TARGETS));
    return {
      first,
      others: undefined,
      node,
      sequences,
      types: objects(shape, TYPE_READS).length > 0,
      valueShapes: numbers(valueShapes),
      referrers,
      units: Math.max(
        1,
        sequences.reduce((units, steps) => units + 1 + steps.length, referrers.length),
      ),
    };
  };

  /** What the shapes collected so far read. */
  const worked: ShapeReads[] = [];
  /** The reads of a shape applied to the node that `prefix` reaches. Shapes are not recursive. */
  const collect = (shape: number, prefix: number) => {
    // The first collection of a shape reaches every shape below it, so when it has ended, no later
    // one can find a recursion there.
    if (open.has(shape)) throw new Unbounded('a recursive shape');
    const known = worked[shape];
    // What a shape reads at a node follows from the shape and the steps to the node alone, so a
    // shape reached again at the same node, along another route or by another parameter, adds
    // nothing. Without this, such a shape at every level doubles the work per level.
    if (known && (known.first === prefix || known.others?.has(prefix))) {
      spend(0);
      return;
    }
    if (known) {
      spend(known.units - 1);
      (known.others ??= new Set()).add(prefix);
    }
    const reads = known ?? (worked[shape] = workOut(shape, prefix));
    if (!known) open.add(shape);
    if (reads.node) add(prefix, undefined, false);
    for (const steps of reads.sequences) {
      let reached = prefix;
      for (const next of steps) reached = extend(reached, next);
      if (reads.types) add(reached, TYPE, false);
      for (const member of reads.valueShapes) collect(member, reached);
    }
    // An object target reads the triples that point at the focus node.
    for (const predicate of reads.referrers) add(prefix, predicate, true);
    if (!known) open.delete(shape);
  };

  try {
    const roots = triplesOf.flatMap((triples, subject) =>
      triples.some(
        (t) =>
          (t.predicate.value === RDF_TYPE &&
            t.object.type === 'iri' &&
            (t.object.value === SH_NODE_SHAPE_URI || t.object.value === SH_PROPERTY_SHAPE_URI)) ||
          ROOT_PARAMETERS.includes(t.predicate.value),
      )
        ? [subject]
        : [],
    );
    add(0, undefined, false);
    for (const root of roots) collect(root, 0);
  } catch (error) {
    if (error instanceof Unbounded) {
      return { incremental: false, reason: error.message, patterns: [], shapeSubjects };
    }
    // The nesting of the shapes has no bound of its own: with the bound at its maximum, or at a
    // node after the first, a chain of a few thousand nested shapes takes more of the stack than
    // the bound on the work leaves, and a structure that the bound does not count can pass the
    // largest size of a Set. The shapes then validate in full as well, as the worker can.
    if (error instanceof RangeError) {
      return { incremental: false, reason: READ_ANALYSIS_EXHAUSTED, patterns: [], shapeSubjects };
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
