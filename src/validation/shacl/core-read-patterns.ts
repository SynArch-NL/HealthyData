import type { CoreTriple } from './core-dataset';

const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS_SUBCLASS_OF = 'http://www.w3.org/2000/01/rdf-schema#subClassOf';
const OWL_IMPORTS = 'http://www.w3.org/2002/07/owl#imports';
const RDF_TYPE = RDF + 'type';

/** One step of a SHACL path: from a node to the objects (forward) or subjects (inverse) of a predicate. */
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
  /** False when a shape can read without bound or uses a construct the analysis does not cover. */
  readonly incremental: boolean;
  readonly reason?: string;
  readonly patterns: readonly ReadPattern[];
  /** The subjects of the shape triples: a change to their triples is a change to the shapes. */
  readonly shapeSubjects: ReadonlySet<string>;
}

class Unbounded extends Error {}

/**
 * Derives from the shape triples (the shapes, their lists and paths, and the `rdfs:subClassOf`
 * ontology, as the validation worker compiles them) every read that validating a focus node can
 * make. Each property shape reads its path step by step and then whatever its value constraints
 * read at the value nodes: `sh:class` the `rdf:type`, nested shapes their own reads. A focus node
 * always reads its own triples, which covers its targets, `sh:closed` and the pair constraints.
 * A nested shape reads only what its constraints read at the node it applies to, since targets do
 * not apply there: all of that node's triples only for `sh:closed` and the pair constraints, so a
 * change to a node that is checked only with `sh:class` affects its referrers only through `rdf:type`.
 * Two reads follow from how the worker and shacl-engine run, not from SHACL: whether that node is an
 * RDF list node, and the value constraints of a qualified value shape below a value node, which run
 * on the value node of the enclosing context.
 */
export function analyzeShapes(shapeTriples: readonly CoreTriple[]): ReadModel {
  const bySubject = new Map<string, CoreTriple[]>();
  for (const triple of shapeTriples) {
    const list = bySubject.get(triple.subject.value);
    if (list) list.push(triple);
    else bySubject.set(triple.subject.value, [triple]);
  }
  const shapeSubjects = new Set(bySubject.keys());
  const objects = (subject: string, predicate: string) =>
    (bySubject.get(subject) ?? []).filter((t) => t.predicate.value === predicate).map((t) => t.object.value);
  const list = (head: string): string[] => {
    const members: string[] = [];
    const seen = new Set<string>();
    let node = head;
    while (node !== RDF + 'nil') {
      if (seen.has(node)) throw new Unbounded('cyclic RDF list');
      seen.add(node);
      const [first] = objects(node, RDF + 'first');
      const [rest] = objects(node, RDF + 'rest');
      if (first === undefined || rest === undefined) throw new Unbounded('malformed RDF list');
      members.push(first);
      node = rest;
    }
    return members;
  };

  /** The step sequences that a path can take; every alternative is one sequence. */
  const branches = (path: string, inverse: boolean): PathStep[][] => {
    const definitions = bySubject.get(path) ?? [];
    const one = (predicate: string) => definitions.find((t) => t.predicate.value === predicate)?.object.value;
    if (definitions.some((t) => t.predicate.value === RDF + 'first')) {
      let result: PathStep[][] = [[]];
      const members = list(path);
      for (const member of inverse ? [...members].reverse() : members) {
        const next = branches(member, inverse);
        result = result.flatMap((prefix) => next.map((branch) => [...prefix, ...branch]));
      }
      return result;
    }
    const alternative = one(SH + 'alternativePath');
    if (alternative !== undefined) return list(alternative).flatMap((member) => branches(member, inverse));
    const inversePath = one(SH + 'inversePath');
    if (inversePath !== undefined) return branches(inversePath, !inverse);
    const zeroOrOne = one(SH + 'zeroOrOnePath');
    if (zeroOrOne !== undefined) return [[], ...branches(zeroOrOne, inverse)];
    if (one(SH + 'zeroOrMorePath') !== undefined || one(SH + 'oneOrMorePath') !== undefined) {
      throw new Unbounded('a path of unbounded length');
    }
    return [[{ predicate: path, inverse }]];
  };

  const patterns = new Map<string, ReadPattern>();
  const add = (steps: readonly PathStep[], predicate: string | undefined, inverse: boolean) => {
    const pattern = { steps: [...steps], predicate, inverse };
    patterns.set(JSON.stringify(pattern), pattern);
  };
  const listMembers = (shape: string, predicate: string) => objects(shape, predicate).flatMap((head) => list(head));

  /**
   * The reads of a shape applied to the node that `prefix` reaches. `inherited` is where the value
   * node of the enclosing context lies (undefined at a root): shacl-engine 1.1.2 runs a node shape's
   * value constraints and nested shapes on that node, which differs from the focus node only below a
   * qualified value shape (see there). Shapes are not recursive.
   */
  const collect = (shape: string, prefix: readonly PathStep[], inherited: readonly PathStep[] | undefined, stack: ReadonlySet<string>) => {
    if (stack.has(shape)) throw new Unbounded('a recursive shape');
    const inner = new Set([...stack, shape]);
    // The worker gives an RDF list node the term kind of a blank node, which it sees from the node's
    // rdf:first and rdf:rest, so a nested shape reads those at its node. A change to them is a shape
    // change, which validates in full; this read only puts the node's triples in the subgraph.
    if (prefix.length > 0) add(prefix, RDF + 'first', false);
    const constraints = bySubject.get(shape) ?? [];
    for (const triple of constraints) {
      const name = triple.predicate.value.startsWith(SH) ? triple.predicate.value.slice(SH.length) : undefined;
      if (name === 'qualifiedValueShapesDisjoint') throw new Unbounded('sh:qualifiedValueShapesDisjoint');
      // Apart from the paths below and the rdf:type of sh:class, these are the only constraints that
      // read triples of the node the shape applies to; the others look only at the value node's term.
      if (name === 'closed' || name === 'equals' || name === 'disjoint' || name === 'lessThan' || name === 'lessThanOrEquals') {
        add(prefix, undefined, false);
      }
    }
    const hasClass = objects(shape, SH + 'class').length > 0;
    // Like sh:node, sh:property applies to the value nodes: the focus node of a node shape, the path
    // values of a property shape.
    const nested = [
      ...objects(shape, SH + 'node'),
      ...objects(shape, SH + 'property'),
      ...objects(shape, SH + 'not'),
      ...listMembers(shape, SH + 'and'),
      ...listMembers(shape, SH + 'or'),
      ...listMembers(shape, SH + 'xone'),
    ];
    const paths = objects(shape, SH + 'path');
    if (paths.length === 0) {
      const at = inherited ?? prefix;
      if (hasClass) add(at, RDF_TYPE, false);
      for (const member of nested) collect(member, at, inherited, inner);
    }
    for (const branch of paths.flatMap((path) => branches(path, false))) {
      branch.forEach((step, index) => add([...prefix, ...branch.slice(0, index)], step.predicate, step.inverse));
      const values = [...prefix, ...branch];
      if (hasClass) add(values, RDF_TYPE, false);
      for (const member of nested) collect(member, values, values, inner);
      // shacl-engine 1.1.2 validates a qualified value shape with the qualified value as focus node but
      // keeps the value node of this shape's context, so the qualified shape's value constraints and
      // nested shapes run there; at every level of nested qualified shapes that is the same node.
      for (const member of objects(shape, SH + 'qualifiedValueShape')) collect(member, values, inherited, inner);
    }
    // An object target reads the triples that point at the focus node.
    for (const predicate of objects(shape, SH + 'targetObjectsOf')) add(prefix, predicate, true);
  };

  try {
    const roots = [...bySubject.keys()].filter((subject) => (bySubject.get(subject) ?? []).some((t) =>
      (t.predicate.value === RDF_TYPE && (t.object.value === SH + 'NodeShape' || t.object.value === SH + 'PropertyShape'))
      || ['targetClass', 'targetNode', 'targetSubjectsOf', 'targetObjectsOf', 'property', 'path'].some((name) => t.predicate.value === SH + name)));
    add([], undefined, false);
    for (const root of roots) collect(root, [], undefined, new Set());
  } catch (error) {
    if (error instanceof Unbounded) {
      return { incremental: false, reason: error.message, patterns: [], shapeSubjects };
    }
    throw error;
  }
  return { incremental: true, patterns: [...patterns.values()], shapeSubjects };
}

export const RDF_FIRST = RDF + 'first';
export const RDF_REST = RDF + 'rest';
export const SHACL_NAMESPACE = SH;

/**
 * The lexical half of the `shapes:write` rule (ADR 0001): a triple with a SHACL term as subject,
 * predicate or IRI object touches the shapes. The other half looks at what the subjects already are
 * in the store (`CoreDatasetRepository.touchesStoredShapes`): a triple without a SHACL term can
 * still change a shape, for example a member of the list of `sh:in`. Unlike {@link isShapeChange},
 * an RDF list, `rdfs:subClassOf` or `owl:imports` in itself is not a shape change: those occur in
 * data too.
 */
export function containsShapeTriples(triples: readonly CoreTriple[]): boolean {
  return triples.some((triple) =>
    triple.subject.value.startsWith(SH)
    || triple.predicate.value.startsWith(SH)
    || (triple.object.type === 'iri' && triple.object.value.startsWith(SH)));
}

/** Subjects that a change shows to be RDF list nodes: those of its `rdf:first` and `rdf:rest` triples. */
export function listNodeSubjects(triples: readonly CoreTriple[]): string[] {
  return [...new Set(triples.filter((triple) => triple.predicate.value === RDF_FIRST || triple.predicate.value === RDF_REST).map((triple) => triple.subject.value))];
}

/**
 * Whether a changed triple changes the shapes or their ontology, so that only a full validation
 * can judge the write: SHACL terms, RDF lists, `rdfs:subClassOf`, `owl:imports`, or a triple of a
 * subject of the shape triples.
 */
export function isShapeChange(triple: CoreTriple, model: ReadModel): boolean {
  const predicate = triple.predicate.value;
  return predicate.startsWith(SH)
    || (triple.object.type === 'iri' && triple.object.value.startsWith(SH))
    || predicate === RDF + 'first'
    || predicate === RDF + 'rest'
    || predicate === RDFS_SUBCLASS_OF
    || predicate === OWL_IMPORTS
    || model.shapeSubjects.has(triple.subject.value);
}
