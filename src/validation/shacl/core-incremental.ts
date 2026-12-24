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

/**
 * `of`, worked out once for each term object. A walk over the dataset comes along the same terms at
 * many places, and to look a long value up takes time in proportion to its length (value-set.ts).
 */
function oncePerTerm<T extends string | number>(of: (term: CoreTerm) => T): (term: CoreTerm) => T {
  const known = new Map<CoreTerm, T>();
  return (term) => {
    let found = known.get(term);
    if (found === undefined) {
      found = of(term);
      known.set(term, found);
    }
    return found;
  };
}

/** Stands for the number of a predicate that no pattern has. */
const NONE = -2;
/** The numbers of the predicates of triples among `predicates`; {@link NONE} for another one. */
function numbersAmong(predicates: ValueSet): (predicate: CoreTerm) => number {
  const find = ({ value }: CoreTerm) => predicates.find(value) ?? NONE;
  const findLong = oncePerTerm(find);
  return (predicate) => {
    if (predicate.type !== 'iri') return NONE;
    return predicate.value.length > VALUE_KEY_MAX_LENGTH ? findLong(predicate) : find(predicate);
  };
}

/** The terms without repeats, by {@link termKey}, in the order of their first occurrence. */
export function uniqueTerms(terms: Iterable<CoreTerm>, keyOf = termKey): CoreTerm[] {
  const byKey = new Map<string, CoreTerm>();
  for (const term of terms) {
    const key = keyOf(term);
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
 * inserted ones, which it finds by their subject and by their object.
 */
export function plannedReader(reader: GraphReader, change: DatasetChange): GraphReader {
  const deleted = new Set(change.deleted.map((triple) => triple.id));
  const kept = (triples: readonly CoreTriple[]) =>
    triples.filter((triple) => !deleted.has(triple.id));
  const bySubject = new Map<string, CoreTriple[]>();
  const byObject = new Map<string, Map<number, CoreTriple[]>>();
  const insertedPredicates = new ValueSet();
  for (const triple of change.inserted) {
    append(bySubject, termKey(triple.subject), triple);
    if (triple.predicate.type !== 'iri') continue;
    const key = termKey(triple.object);
    const pointing = byObject.get(key) ?? new Map<number, CoreTriple[]>();
    byObject.set(key, pointing);
    append(pointing, insertedPredicates.add(triple.predicate.value), triple);
  }
  const keysOf = (nodes: readonly CoreTerm[]) => [...new Set(nodes.map(termKey))];
  return {
    async triplesOfSubjects(nodes) {
      return [
        ...kept(await reader.triplesOfSubjects(nodes)),
        ...keysOf(nodes).flatMap((key) => bySubject.get(key) ?? []),
      ];
    },
    async triplesWithObjects(predicates, nodes) {
      const wanted = [...new ValueSet(predicates)].flatMap(
        (predicate) => insertedPredicates.find(predicate) ?? [],
      );
      return [
        ...kept(await reader.triplesWithObjects(predicates, nodes)),
        ...keysOf(nodes).flatMap((key) => {
          const pointing = byObject.get(key);
          return pointing ? wanted.flatMap((predicate) => pointing.get(predicate) ?? []) : [];
        }),
      ];
    },
  };
}

/**
 * A place in the read patterns: the node that a sequence of steps from a focus node leads to. The
 * patterns that begin with the same steps share their places. Nested shapes can have thousands of
 * patterns, most of which begin alike, so a write follows the places from the nodes that it
 * changes, and reads those once, instead of once for each pattern (#319).
 */
interface Place {
  /** The place before it, and the step from there; none for a focus node. */
  readonly from: Place | undefined;
  readonly predicate: number;
  readonly inverse: boolean;
  /** The places one step further, by the predicate of a step to the objects of the node. */
  toObjects: Map<number, Place> | undefined;
  /** The places one step further, by the predicate of a step to the subjects that point at it. */
  toSubjects: Map<number, Place> | undefined;
  /**
   * Whether a pattern passes here or ends here. The last read of a pattern that reads the triples
   * that point at a node has a place too, which that pattern does not come to: it reads only the
   * triples that lead there.
   */
  passed: boolean;
}

const newPlace = (from: Place | undefined, predicate: number, inverse: boolean): Place => ({
  from,
  predicate,
  inverse,
  toObjects: undefined,
  toSubjects: undefined,
  passed: false,
});

/** The place one step after `place`, made when it is not there. */
function placeAfter(place: Place, predicate: number, inverse: boolean): Place {
  const next = inverse ? (place.toSubjects ??= new Map()) : (place.toObjects ??= new Map());
  let after = next.get(predicate);
  if (after === undefined) {
    after = newPlace(place, predicate, inverse);
    next.set(predicate, after);
  }
  return after;
}

/**
 * The read patterns of a model by their places. The predicates are numbered (value-set.ts), so that
 * no map has an IRI of any length as its key.
 */
interface PatternPlaces {
  readonly predicates: ValueSet;
  /** The place of the focus node. */
  readonly focus: Place;
  /**
   * The places at which a pattern reads the triples with a predicate: `subject` those that have the
   * node there as subject, `object` those that have it as object.
   */
  readonly reads: Record<'subject' | 'object', Map<number, Place[]>>;
}

/** Stands for the number of a predicate in a pattern that reads every one of them. */
const ANY = -1;
/** The places of each model, made at its first use: the shapes stay the same over many writes. */
const placesByModel = new WeakMap<ReadModel, PatternPlaces>();

function patternPlaces(model: ReadModel): PatternPlaces {
  const known = placesByModel.get(model);
  if (known !== undefined) return known;
  const focus = newPlace(undefined, ANY, false);
  focus.passed = true;
  const places: PatternPlaces = {
    predicates: new ValueSet(),
    focus,
    reads: { subject: new Map(), object: new Map() },
  };
  // The analysis makes one object for each step, however many patterns take it.
  const numbers = new Map<PathStep, number>();
  const numberOf = (step: PathStep): number => {
    const number = numbers.get(step) ?? places.predicates.add(step.predicate);
    numbers.set(step, number);
    return number;
  };
  for (const { steps, predicate, inverse } of model.patterns) {
    let place = focus;
    for (const step of steps) {
      place = placeAfter(place, numberOf(step), step.inverse);
      place.passed = true;
    }
    const read = predicate === undefined ? ANY : places.predicates.add(predicate);
    append(places.reads[inverse ? 'object' : 'subject'], read, place);
    if (inverse && read !== ANY) placeAfter(place, read, true);
  }
  placesByModel.set(model, places);
  return places;
}

function append<Key, Value>(lists: Map<Key, Value[]>, key: Key, value: Value): void {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}

/** Where a walk can go from a node, by predicate: to its objects, and to its subjects. */
interface Ways<At> {
  readonly toObjects: ReadonlyMap<number, At>;
  readonly toSubjects: ReadonlyMap<number, At>;
}

/**
 * The work that reading for an incremental validation may take, in the triples that a full
 * validation takes as long for (#319). The reads follow the shapes and the data, and a few triples
 * can lead along very many of the ways that nested shapes read. So they end where they take longer
 * than the full validation of the store, by this count, which then takes their place.
 */
export class ReadBudget {
  private left: number;
  /** For a store of `triples`, and some more for a small one, whose reads take little time. */
  constructor(triples: number) {
    this.left = triples + 10_000;
  }
  spend(work: number): void {
    this.left -= work;
    if (this.left < 0) throw new CostlyChange();
  }
}
/** A change that takes longer to read than a full validation: it is validated in full. */
export class CostlyChange extends Error {}
/** The work of one read of the store, whatever it gives. */
const READ_WORK = 150;
/** The work of a triple that a read gives, or that a walk goes along, which needs no new read. */
const TRIPLE_WORK = 1 / 4;
/** The characters of values that a read asks for or gives that take the work of one such triple. */
const CHARACTERS = 1000;
/** The lookups of a node and a predicate that take the work of one triple of a full validation. */
const LOOKUPS = 100;
/** More lookups than this for one read take longer than to read again. */
const MOST_LOOKUPS = 10_000;

/** `reader`, whose reads are paid from `budget`. */
function paidReader(reader: GraphReader, budget: ReadBudget): GraphReader {
  const paid = async (nodes: readonly CoreTerm[], read: Promise<CoreTriple[]>) => {
    const triples = await read;
    let characters = 0;
    for (const { value } of nodes) characters += value.length;
    for (const { subject, predicate, object } of triples)
      characters += subject.value.length + predicate.value.length + object.value.length;
    budget.spend(READ_WORK + (triples.length + characters / CHARACTERS) * TRIPLE_WORK);
    return triples;
  };
  return {
    triplesOfSubjects: (nodes) => paid(nodes, reader.triplesOfSubjects(nodes)),
    triplesWithObjects: (predicates, nodes) =>
      paid(nodes, reader.triplesWithObjects(predicates, nodes)),
  };
}

/** The reads of a walk, with the predicates by their numbers. */
interface Reads {
  /** The triples whose subject is one of the nodes. */
  from(nodes: readonly CoreTerm[]): Promise<readonly CoreTriple[]>;
  /** The triples with one of the predicates whose object is one of the nodes. */
  to(predicates: readonly number[], nodes: readonly CoreTerm[]): Promise<readonly CoreTriple[]>;
}

function readsOf(reader: GraphReader, predicates: ValueSet): Reads {
  return {
    from: (nodes) => reader.triplesOfSubjects(nodes),
    to: (numbers, nodes) =>
      reader.triplesWithObjects(
        numbers.map((number) => predicates.at(number)!),
        nodes,
      ),
  };
}

/** `reads` that read the triples of a node, and those with a predicate that point at it, once. */
function readsOnce(
  reads: Reads,
  budget: ReadBudget,
  numberOf: (predicate: CoreTerm) => number,
  keyOf: (term: CoreTerm) => string,
): Reads {
  const from = new Map<string, CoreTriple[]>();
  const to = new Map<string, Map<number, CoreTriple[]>>();
  return {
    async from(nodes) {
      const unread = nodes.filter((node) => !from.has(keyOf(node)));
      if (unread.length > 0) {
        for (const node of unread) from.set(keyOf(node), []);
        for (const triple of await reads.from(unread))
          from.get(keyOf(triple.subject))?.push(triple);
      }
      return nodes.flatMap((node) => from.get(keyOf(node)) ?? []);
    },
    async to(predicates, nodes) {
      const lookups = nodes.length * predicates.length;
      if (lookups > MOST_LOOKUPS) return reads.to(predicates, nodes);
      budget.spend(lookups / LOOKUPS);
      const unread = nodes.filter((node) => {
        const known = to.get(keyOf(node));
        return known === undefined || predicates.some((predicate) => !known.has(predicate));
      });
      if (unread.length > 0) {
        for (const node of unread) {
          const known = to.get(keyOf(node)) ?? new Map<number, CoreTriple[]>();
          to.set(keyOf(node), known);
          // Anew also for a predicate that was read before, as this read gives its triples again.
          for (const predicate of predicates) known.set(predicate, []);
        }
        for (const triple of await reads.to(predicates, unread))
          to.get(keyOf(triple.object))?.get(numberOf(triple.predicate))?.push(triple);
      }
      return nodes.flatMap((node) => {
        const known = to.get(keyOf(node));
        return predicates.flatMap((predicate) => known?.get(predicate) ?? []);
      });
    },
  };
}

/** What a walk goes by: the numbers of the predicates, the keys of the terms, and its reads. */
interface Walk<At> {
  readonly numberOf: (predicate: CoreTerm) => number;
  readonly keyOf: (term: CoreTerm) => string;
  readonly reads: Reads;
  readonly budget: ReadBudget;
  /** Where the patterns go on from `at`. */
  waysFrom(at: At): Ways<At>;
  /** Gets the nodes that each sequence of steps reaches. */
  reach(at: At, nodes: readonly CoreTerm[]): void;
  /** Gets the triples of each step to the subjects that point at a node. */
  backwards?(triples: readonly CoreTriple[]): void;
}

/**
 * Walks over the dataset from `nodes`, which are at `at`, as far as it goes, with at most two reads
 * at each sequence of steps that reaches a node, whatever the number of steps that can follow.
 */
async function walk<At>(by: Walk<At>, at: At, nodes: readonly CoreTerm[]): Promise<void> {
  if (nodes.length === 0) return;
  by.reach(at, nodes);
  const { toObjects, toSubjects } = by.waysFrom(at);
  // Only the nodes are kept while the walk goes on, not the triples that led there.
  const next: Array<Array<[At, CoreTerm[]]>> = [];
  if (toObjects.size > 0) next.push(lead(by, toObjects, await by.reads.from(nodes), 'object'));
  if (toSubjects.size > 0) {
    const triples = await by.reads.to([...toSubjects.keys()], nodes);
    by.backwards?.(triples);
    next.push(lead(by, toSubjects, triples, 'subject'));
  }
  for (const led of next) for (const [then, there] of led) await walk(by, then, there);
}

/** Where the triples lead, by their predicates: the nodes at their `end`. */
function lead<At>(
  { numberOf, keyOf, budget }: Walk<At>,
  ways: ReadonlyMap<number, At>,
  triples: readonly CoreTriple[],
  end: 'subject' | 'object',
): Array<[At, CoreTerm[]]> {
  budget.spend(triples.length * TRIPLE_WORK);
  return [...byPredicate(triples, numberOf, ways)].map(([predicate, read]) => [
    ways.get(predicate)!,
    uniqueTerms(
      read.map((triple) => triple[end]),
      keyOf,
    ),
  ]);
}

const NO_PLACES: ReadonlyMap<number, Place> = new Map();
/** On from a place in the patterns: the places one step further. */
const waysOn = ({ toObjects, toSubjects }: Place): Ways<Place> => ({
  toObjects: toObjects ?? NO_PLACES,
  toSubjects: toSubjects ?? NO_PLACES,
});

/** Back from places in the patterns: the places before each, by the step between them. */
function waysBack(places: ReadonlySet<Place>): Ways<Set<Place>> {
  const toObjects = new Map<number, Set<Place>>();
  const toSubjects = new Map<number, Set<Place>>();
  for (const { from, predicate, inverse } of places) {
    if (from === undefined) continue;
    // Back from the object of a triple is to its subject, and the other way around.
    const ways = inverse ? toObjects : toSubjects;
    const before = ways.get(predicate);
    if (before) before.add(from);
    else ways.set(predicate, new Set([from]));
  }
  return { toObjects, toSubjects };
}

/** The triples by the number of their predicate, for the predicates looked for. */
function byPredicate(
  triples: readonly CoreTriple[],
  numberOf: (predicate: CoreTerm) => number,
  wanted: { has(predicate: number): boolean },
): Map<number, CoreTriple[]> {
  const grouped = new Map<number, CoreTriple[]>();
  for (const triple of triples) {
    const predicate = numberOf(triple.predicate);
    if (wanted.has(predicate)) append(grouped, predicate, triple);
  }
  return grouped;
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
  budget: ReadBudget,
): Promise<CoreTerm[]> {
  const changed = [...change.deleted, ...change.inserted];
  const { predicates, focus: start, reads } = patternPlaces(model);
  // The predicates that are read at the same nodes, such as those of new resources with all their
  // properties, share the walk back from there.
  const keyOf = oncePerTerm(termKey);
  const numberOf = numbersAmong(predicates);
  const starts = new Map<string, { nodes: CoreTerm[]; places: Set<Place> }>();
  const numbers = new Map<string, number>();
  const nodeNumber = (node: CoreTerm) => {
    const key = keyOf(node);
    const number = numbers.get(key) ?? numbers.size;
    numbers.set(key, number);
    return number;
  };
  for (const end of ['subject', 'object'] as const) {
    const read = [...byPredicate(changed, numberOf, reads[end])];
    if (reads[end].has(ANY)) read.push([ANY, changed]);
    for (const [predicate, triples] of read) {
      const nodes = uniqueTerms(
        triples.map((triple) => triple[end]),
        keyOf,
      );
      const key = nodes
        .map(nodeNumber)
        .sort((a, b) => a - b)
        .join(' ');
      const same = starts.get(key) ?? { nodes, places: new Set() };
      starts.set(key, same);
      for (const place of reads[end].get(predicate)!) same.places.add(place);
    }
  }
  const focus: CoreTerm[] = [];
  const back: Walk<ReadonlySet<Place>> = {
    numberOf,
    keyOf,
    reads: readsOnce(readsOf(paidReader(reader, budget), predicates), budget, numberOf, keyOf),
    budget,
    waysFrom: waysBack,
    reach(at, nodes) {
      if (at.has(start)) for (const node of nodes) focus.push(node);
    },
  };
  for (const { nodes, places } of starts.values()) await walk(back, places, nodes);
  return uniqueTerms(focus, keyOf);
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
  budget: ReadBudget,
): Promise<CoreTriple[]> {
  const { predicates, focus: start } = patternPlaces(model);
  const keyOf = oncePerTerm(termKey);
  const numberOf = numbersAmong(predicates);
  const reads = readsOnce(readsOf(paidReader(reader, budget), predicates), budget, numberOf, keyOf);
  const nodes = new Map<string, CoreTerm>();
  const triples = new Map<string, CoreTriple>();
  const add = (read: readonly CoreTriple[]) => {
    for (const triple of read) triples.set(triple.id, triple);
  };
  const on: Walk<Place> = {
    numberOf,
    keyOf,
    reads,
    budget,
    waysFrom: waysOn,
    reach(place, reached) {
      if (place.passed) for (const node of reached) nodes.set(keyOf(node), node);
    },
    backwards: add,
  };
  await walk(on, start, focus);
  add(await reads.from([...nodes.values()]));
  return [...triples.values()];
}
