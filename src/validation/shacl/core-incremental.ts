import type { CoreTriple } from './core-dataset';
import type { ReadModel } from './core-read-patterns';

/** Access to the stored dataset that incremental validation needs: triples by subject and by object. */
export interface GraphReader {
  /** The stored triples whose subject is one of the nodes. */
  triplesOfSubjects(nodes: readonly string[]): Promise<CoreTriple[]>;
  /** The stored triples with one of the predicates whose object is one of the nodes. */
  triplesWithObjects(predicates: readonly string[], nodes: readonly string[]): Promise<CoreTriple[]>;
}

/** The triples that a write deletes and inserts. */
export interface DatasetChange {
  readonly deleted: readonly CoreTriple[];
  readonly inserted: readonly CoreTriple[];
}

/** The dataset after a planned change: the stored triples without the deleted ones, plus the inserted ones. */
export function plannedReader(reader: GraphReader, change: DatasetChange): GraphReader {
  const deleted = new Set(change.deleted.map((triple) => triple.id));
  return {
    async triplesOfSubjects(nodes) {
      const wanted = new Set(nodes);
      return [
        ...(await reader.triplesOfSubjects(nodes)).filter((triple) => !deleted.has(triple.id)),
        ...change.inserted.filter((triple) => wanted.has(triple.subject.value)),
      ];
    },
    async triplesWithObjects(predicates, nodes) {
      const wantedPredicates = new Set(predicates);
      const wantedNodes = new Set(nodes);
      return [
        ...(await reader.triplesWithObjects(predicates, nodes)).filter((triple) => !deleted.has(triple.id)),
        ...change.inserted.filter((triple) => wantedPredicates.has(triple.predicate.value)
          && triple.object.type === 'iri' && wantedNodes.has(triple.object.value)),
      ];
    },
  };
}

const unique = (values: Iterable<string>) => [...new Set(values)];

/**
 * The focus nodes whose validation a change can affect, in the dataset after the change that
 * `reader` gives. A changed triple matters to every read pattern that reads it: the pattern's
 * steps, walked back from the node it reads, lead to the focus nodes. The subjects of the
 * changed triples are always among them, since a focus node reads all its own triples.
 */
export async function affectedFocusNodes(model: ReadModel, change: DatasetChange, reader: GraphReader): Promise<Set<string>> {
  const changed = [...change.deleted, ...change.inserted];
  const focus = new Set<string>();
  for (const pattern of model.patterns) {
    const anchors = new Set<string>();
    for (const triple of changed) {
      if (pattern.predicate !== undefined && triple.predicate.value !== pattern.predicate) continue;
      if (!pattern.inverse) anchors.add(triple.subject.value);
      else if (triple.object.type === 'iri') anchors.add(triple.object.value);
    }
    let frontier = [...anchors];
    for (let index = pattern.steps.length - 1; index >= 0 && frontier.length > 0; index--) {
      const step = pattern.steps[index]!;
      frontier = step.inverse
        ? unique((await reader.triplesOfSubjects(frontier))
          .filter((triple) => triple.predicate.value === step.predicate && triple.object.type === 'iri')
          .map((triple) => triple.object.value))
        : unique((await reader.triplesWithObjects([step.predicate], frontier)).map((triple) => triple.subject.value));
    }
    for (const node of frontier) focus.add(node);
  }
  return focus;
}

/**
 * The triples that validating the focus nodes reads, in the dataset that `reader` gives: all
 * triples of the focus nodes and of every node their read patterns reach, and the triples that
 * point at a reached node where a pattern reads backwards.
 */
export async function focusSubgraph(model: ReadModel, focus: ReadonlySet<string>, reader: GraphReader): Promise<CoreTriple[]> {
  const nodes = new Set(focus);
  const backwardReads: Array<{ predicate: string; nodes: string[] }> = [];
  for (const pattern of model.patterns) {
    let frontier = [...focus];
    for (const step of pattern.steps) {
      if (frontier.length === 0) break;
      frontier = step.inverse
        ? unique((await reader.triplesWithObjects([step.predicate], frontier)).map((triple) => triple.subject.value))
        : unique((await reader.triplesOfSubjects(frontier))
          .filter((triple) => triple.predicate.value === step.predicate && triple.object.type === 'iri')
          .map((triple) => triple.object.value));
      frontier.forEach((node) => nodes.add(node));
    }
    if (pattern.inverse && pattern.predicate !== undefined && frontier.length > 0) {
      backwardReads.push({ predicate: pattern.predicate, nodes: frontier });
    }
  }
  const triples = new Map<string, CoreTriple>();
  for (const triple of await reader.triplesOfSubjects([...nodes])) triples.set(triple.id, triple);
  for (const read of backwardReads) {
    for (const triple of await reader.triplesWithObjects([read.predicate], read.nodes)) triples.set(triple.id, triple);
  }
  return [...triples.values()];
}
