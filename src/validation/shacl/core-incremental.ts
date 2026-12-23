import type { CoreTerm, CoreTriple } from './core-dataset';
import type { ReadModel } from './core-read-patterns';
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
  const focus: CoreTerm[] = [];
  for (const pattern of model.patterns) {
    let frontier = uniqueTerms(
      changed
        .filter(
          (triple) => pattern.predicate === undefined || isIri(triple.predicate, pattern.predicate),
        )
        .map((triple) => (pattern.inverse ? triple.object : triple.subject)),
    );
    for (let index = pattern.steps.length - 1; index >= 0 && frontier.length > 0; index--) {
      const step = pattern.steps[index]!;
      frontier = step.inverse
        ? uniqueTerms(
            (await reader.triplesOfSubjects(frontier))
              .filter((triple) => isIri(triple.predicate, step.predicate))
              .map((triple) => triple.object),
          )
        : uniqueTerms(
            (await reader.triplesWithObjects([step.predicate], frontier)).map(
              (triple) => triple.subject,
            ),
          );
    }
    for (const node of frontier) focus.push(node);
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
  const backwardReads: Array<{ predicate: string; nodes: CoreTerm[] }> = [];
  for (const pattern of model.patterns) {
    let frontier = [...focus];
    for (const step of pattern.steps) {
      if (frontier.length === 0) break;
      frontier = step.inverse
        ? uniqueTerms(
            (await reader.triplesWithObjects([step.predicate], frontier)).map(
              (triple) => triple.subject,
            ),
          )
        : uniqueTerms(
            (await reader.triplesOfSubjects(frontier))
              .filter((triple) => isIri(triple.predicate, step.predicate))
              .map((triple) => triple.object),
          );
      for (const node of frontier) nodes.set(termKey(node), node);
    }
    if (pattern.inverse && pattern.predicate !== undefined && frontier.length > 0) {
      backwardReads.push({ predicate: pattern.predicate, nodes: frontier });
    }
  }
  const triples = new Map<string, CoreTriple>();
  for (const triple of await reader.triplesOfSubjects([...nodes.values()]))
    triples.set(triple.id, triple);
  for (const read of backwardReads) {
    for (const triple of await reader.triplesWithObjects([read.predicate], read.nodes))
      triples.set(triple.id, triple);
  }
  return [...triples.values()];
}
