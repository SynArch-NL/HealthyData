import type { CoreTerm, CoreTriple } from './core-dataset';
import type { PathStep, ReadModel } from './core-read-patterns';
import { XSD_STRING } from './shacl.constants';
import { VALUE_KEY_MAX_LENGTH, ValueSet, valueDigest } from './value-set';

/**
 * The identity of an RDF term: its kind and value, and for a literal its language or else its
 * datatype (`xsd:string` when it names none, as the validation worker builds it). A literal and an
 * IRI of the same spelling are two nodes, and so are two literals that differ only in datatype.
 * The key is the JSON of these when it has at most `VALUE_KEY_MAX_LENGTH` characters, and otherwise
 * `#` and the SHA-256 digest of that JSON (value-set.ts), which no JSON array starts with: so a map
 * of terms looks a term up in time in proportion to its length.
 */
export function termKey(term: CoreTerm): string {
  const key =
    term.type === 'iri'
      ? JSON.stringify(['iri', term.value])
      : JSON.stringify([
          'literal',
          term.value,
          term.language ? '@' + term.language : (term.datatype ?? XSD_STRING),
        ]);
  return key.length <= VALUE_KEY_MAX_LENGTH ? key : '#' + valueDigest(key);
}

/** Whether a term is the IRI `iri`; a literal of that spelling is not. */
export function isIri(term: CoreTerm, iri: string): boolean {
  return term.type === 'iri' && term.value === iri;
}

/** The terms without repeats, by {@link termKey}, in the order of their first occurrence. */
export function uniqueTerms(terms: Iterable<CoreTerm>): CoreTerm[] {
  const byKey = new Map<string, CoreTerm>();
  for (const term of terms) {
    const key = termKey(term);
    if (!byKey.has(key)) byKey.set(key, term);
  }
  return [...byKey.values()];
}

/**
 * A node that a reader cannot look up in the store: a literal whose value the parse of its datatype
 * refuses. Incremental validation then validates in full, which needs no lookup.
 */
export class UnreadableNode extends Error {}

/**
 * Access to the stored dataset that incremental validation needs: triples by subject and by object.
 * Nodes are terms, IRIs and literals alike; predicates are IRIs.
 */
export interface GraphReader {
  /** The stored triples whose subject is one of the nodes. */
  triplesOfSubjects(nodes: readonly CoreTerm[]): Promise<CoreTriple[]>;
  /** The stored triples with one of the predicates whose object is one of the nodes. */
  triplesWithObjects(
    predicates: readonly string[],
    nodes: readonly CoreTerm[],
  ): Promise<CoreTriple[]>;
}

/** The triples that a write deletes and inserts. */
export interface DatasetChange {
  readonly deleted: readonly CoreTriple[];
  readonly inserted: readonly CoreTriple[];
}

/**
 * The dataset after a planned change: the stored triples without the deleted ones, plus the
 * inserted ones.
 */
export function plannedReader(reader: GraphReader, change: DatasetChange): GraphReader {
  const deleted = new Set(change.deleted.map((triple) => triple.id));
  return {
    async triplesOfSubjects(nodes) {
      const wanted = new Set(nodes.map(termKey));
      return [
        ...(await reader.triplesOfSubjects(nodes)).filter((triple) => !deleted.has(triple.id)),
        ...change.inserted.filter((triple) => wanted.has(termKey(triple.subject))),
      ];
    },
    async triplesWithObjects(predicates, nodes) {
      const wantedPredicates = new ValueSet(predicates);
      const wantedNodes = new Set(nodes.map(termKey));
      return [
        ...(await reader.triplesWithObjects(predicates, nodes)).filter(
          (triple) => !deleted.has(triple.id),
        ),
        ...change.inserted.filter(
          (triple) =>
            triple.predicate.type === 'iri' &&
            wantedPredicates.has(triple.predicate.value) &&
            wantedNodes.has(termKey(triple.object)),
        ),
      ];
    },
  };
}

/**
 * Sequences of steps as a tree: the sequences that begin with the same steps share them. Nested
 * shapes can have thousands of read patterns, most of which begin alike, so a write follows the
 * tree from the nodes that it reaches, and reads those once, instead of once for each pattern
 * (#319). Most sequences end where nothing follows, so a map is made when a step needs it.
 */
interface StepTree {
  /** By predicate, what follows a step from a node to its objects. */
  forward: Map<string, StepTree> | undefined;
  /** By predicate, what follows a step from a node to the subjects that point at it. */
  inverse: Map<string, StepTree> | undefined;
  /** Whether the nodes that the steps up to here reach are among those looked for. */
  wanted: boolean;
}
const stepTree = (): StepTree => ({ forward: undefined, inverse: undefined, wanted: false });

/** The tree after one step more, made when it is not there. */
function extend(tree: StepTree, { predicate, inverse }: PathStep): StepTree {
  const next = inverse ? (tree.inverse ??= new Map()) : (tree.forward ??= new Map());
  let following = next.get(predicate);
  if (following === undefined) {
    following = stepTree();
    next.set(predicate, following);
  }
  return following;
}

/**
 * What {@link follow} does with the nodes that a sequence of steps reaches: whether they are among
 * those looked for, the nodes, and the triples of the last step.
 */
type Reach = (wanted: boolean, nodes: readonly CoreTerm[], triples: readonly CoreTriple[]) => void;

/**
 * Follows the trees from `nodes` as far as the dataset goes, with at most two reads after each
 * sequence of steps that reaches a node, whatever the number of trees and of steps that can follow.
 */
async function follow(
  trees: readonly StepTree[],
  nodes: readonly CoreTerm[],
  reader: GraphReader,
  reach: Reach,
): Promise<void> {
  for (const way of ['forward', 'inverse'] as const)
    for (const { next, reached } of await stepOn(trees, way, nodes, reader, reach))
      await follow(next, reached, reader, reach);
}

/** One read for the steps one way: the nodes that each step reaches, and what follows it. */
async function stepOn(
  trees: readonly StepTree[],
  way: 'forward' | 'inverse',
  nodes: readonly CoreTerm[],
  reader: GraphReader,
  reach: Reach,
): Promise<Array<{ next: StepTree[]; reached: CoreTerm[] }>> {
  const steps = trees.flatMap((tree) => tree[way] ?? []);
  if (steps.length === 0) return [];
  const predicates =
    steps.length === 1 ? steps[0]! : new Set(steps.flatMap((step) => [...step.keys()]));
  const read =
    way === 'forward'
      ? await reader.triplesOfSubjects(nodes)
      : await reader.triplesWithObjects([...predicates.keys()], nodes);
  return [...byPredicate(read, predicates)].map(([predicate, triples]) => {
    const next = steps.flatMap((step) => step.get(predicate) ?? []);
    const reached = uniqueTerms(
      triples.map((triple) => (way === 'forward' ? triple.object : triple.subject)),
    );
    reach(isWanted(next), reached, triples);
    return { next, reached };
  });
}

const isWanted = (trees: readonly StepTree[]) => trees.some((tree) => tree.wanted);

/** The triples by their predicate, for the predicates looked for. */
function byPredicate(
  triples: readonly CoreTriple[],
  predicates: { has(predicate: string): boolean },
): Map<string, CoreTriple[]> {
  const grouped = new Map<string, CoreTriple[]>();
  for (const triple of triples) {
    if (triple.predicate.type !== 'iri' || !predicates.has(triple.predicate.value)) continue;
    const same = grouped.get(triple.predicate.value);
    if (same) same.push(triple);
    else grouped.set(triple.predicate.value, [triple]);
  }
  return grouped;
}

/** The read patterns of a model as trees. */
interface PatternTrees {
  /**
   * From a focus node along the steps of each pattern: every node on the way is wanted. A pattern
   * that ends with a backward read has that read as one more step, for its triples; the subjects
   * that it finds are not wanted.
   */
  readonly reads: StepTree;
  /**
   * From the subject or the object of a changed triple, by its predicate, back along the steps of
   * each pattern that reads it: the nodes where a pattern begins are wanted.
   */
  readonly affected: Record<'subject' | 'object', Map<string, StepTree>>;
}

/** The predicate of a pattern that reads every one of them; no IRI is empty. */
const ANY = '';
/** The trees of each model, made at its first use: the shapes stay the same over many writes. */
const treesByModel = new WeakMap<ReadModel, PatternTrees>();

function patternTrees(model: ReadModel): PatternTrees {
  const known = treesByModel.get(model);
  if (known !== undefined) return known;
  const reads = stepTree();
  const affected = { subject: new Map<string, StepTree>(), object: new Map<string, StepTree>() };
  for (const { steps, predicate, inverse } of model.patterns) {
    let at = reads;
    for (const step of steps) {
      at = extend(at, step);
      at.wanted = true;
    }
    if (inverse && predicate !== undefined) extend(at, { predicate, inverse });

    const starts = affected[inverse ? 'object' : 'subject'];
    let back = starts.get(predicate ?? ANY);
    if (back === undefined) {
      back = stepTree();
      starts.set(predicate ?? ANY, back);
    }
    for (let index = steps.length - 1; index >= 0; index--) {
      const step = steps[index]!;
      back = extend(back, { predicate: step.predicate, inverse: !step.inverse });
    }
    back.wanted = true;
  }
  const trees = { reads, affected };
  treesByModel.set(model, trees);
  return trees;
}

/**
 * The focus nodes whose validation a change can affect, in the dataset after the change that
 * `reader` gives. A changed triple matters to every read pattern that reads it: the pattern's
 * steps, walked back from the node it reads, lead to the focus nodes. The subjects of the
 * changed triples are always among them, since a focus node reads all its own triples. A literal
 * is a node like an IRI: an object target or an inverse read can make it a focus node, and a
 * path can lead through it.
 */
export async function affectedFocusNodes(
  model: ReadModel,
  change: DatasetChange,
  reader: GraphReader,
): Promise<CoreTerm[]> {
  const changed = [...change.deleted, ...change.inserted];
  if (changed.length === 0) return [];
  const focus: CoreTerm[] = [];
  const reach = (wanted: boolean, nodes: readonly CoreTerm[]) => {
    if (wanted) for (const node of nodes) focus.push(node);
  };
  const { affected } = patternTrees(model);
  // The predicates that are read at the same nodes, such as those of new resources with all their
  // properties, share the walk back from there.
  const starts = new Map<string, { nodes: CoreTerm[]; trees: StepTree[] }>();
  const numbers = new Map<string, number>();
  const numberOf = (node: CoreTerm) => {
    const key = termKey(node);
    const number = numbers.get(key) ?? numbers.size;
    numbers.set(key, number);
    return number;
  };
  for (const end of ['subject', 'object'] as const) {
    const read = [...byPredicate(changed, affected[end])];
    if (affected[end].has(ANY)) read.push([ANY, changed]);
    for (const [predicate, triples] of read) {
      const nodes = uniqueTerms(triples.map((triple) => triple[end]));
      const key = nodes
        .map(numberOf)
        .sort((a, b) => a - b)
        .join(' ');
      const start = starts.get(key) ?? { nodes, trees: [] };
      starts.set(key, start);
      start.trees.push(affected[end].get(predicate)!);
    }
  }
  for (const { nodes, trees } of starts.values()) {
    reach(isWanted(trees), nodes);
    await follow(trees, nodes, reader, reach);
  }
  return uniqueTerms(focus);
}

/**
 * The triples that validating the focus nodes reads, in the dataset that `reader` gives: all
 * triples of the focus nodes and of every node their read patterns reach, and the triples that
 * point at a reached node where a pattern reads backwards.
 */
export async function focusSubgraph(
  model: ReadModel,
  focus: readonly CoreTerm[],
  reader: GraphReader,
): Promise<CoreTriple[]> {
  const nodes = new Map(focus.map((node) => [termKey(node), node]));
  const triples = new Map<string, CoreTriple>();
  const add = (read: readonly CoreTriple[]) => {
    for (const triple of read) triples.set(triple.id, triple);
  };
  if (focus.length > 0)
    await follow([patternTrees(model).reads], focus, reader, (wanted, reached, read) => {
      if (wanted) for (const node of reached) nodes.set(termKey(node), node);
      add(read);
    });
  add(await reader.triplesOfSubjects([...nodes.values()]));
  return [...triples.values()];
}
