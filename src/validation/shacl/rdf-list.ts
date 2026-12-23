import { RDF_FIRST, RDF_NIL, RDF_REST } from './shacl.constants';

/**
 * The triples of a graph that a walk of an RDF list reads, in the terms of its caller: the terms of
 * HD's triples (`CoreTerm`) or the RDF/JS terms of the validation worker.
 */
export interface ListGraph<T> {
  /** The objects of the node's triples with the predicate, in the order of the triples. */
  objects(node: T, predicate: string): readonly T[];
  /** Whether the term is a literal, which is no node of a list. */
  isLiteral(term: T): boolean;
  /**
   * The key by which a walk knows the node: a number that the caller gives each node, for example.
   * Without it, the walk knows a node by its value.
   */
  key?(node: T): unknown;
}

/** A node of a list, with its `rdf:first` and `rdf:rest` values: one each in a well-formed list. */
export interface ListNode<T> {
  readonly node: T;
  readonly firsts: readonly T[];
  readonly rests: readonly T[];
}

/**
 * Where the walk of a list ended: at `rdf:nil`; at a literal where a node should be; at a node it
 * had walked already, a cycle (or, with a set of walked nodes that the caller shares between walks,
 * a node of a list walked before); or after a node without `rdf:rest`.
 */
export type ListEnd<T> =
  | { readonly at: 'nil' }
  | { readonly at: 'literal'; readonly term: T }
  | { readonly at: 'walked'; readonly term: T }
  | { readonly at: 'open' };

/** The nodes of a list from its head, as far as the walk reached, and where it ended. */
export interface ListWalk<T> {
  readonly nodes: readonly ListNode<T>[];
  readonly end: ListEnd<T>;
}

/**
 * Walks the RDF list that starts at `head`: the one walk of a list for the shape check of the
 * validation worker, the structure of the shapes it turns into blank nodes, the read analysis and
 * the shape triples that `CoreDatasetRepository` reads. The tolerance for a malformed list is the
 * same for all of them: the walk follows the first `rdf:rest` of each node, in the order of the
 * triples, also past a node that is malformed, and ends at `rdf:nil`, at a literal, at a node it
 * has walked, or at a node without `rdf:rest`. Only the IRI `rdf:nil` ends the list: a literal of
 * that spelling is a literal where a node should be, as the engine reads it (#264). Every node
 * reached is a node of the list; whether the list is well-formed is {@link listDefect}, and its
 * members are {@link listMembers}. `walked` is the set of the nodes walked, by their keys
 * (`graph.key`, or else their values), which the caller may share between walks; the walk adds the
 * nodes it reaches, and calls `reached` with each before it goes on, so that what the caller walks
 * from a node can end the walk of the list.
 */
export function walkList<T extends { readonly value: string }>(
  head: T,
  graph: ListGraph<T>,
  walked: Set<unknown> = new Set(),
  reached?: (node: ListNode<T>) => void,
): ListWalk<T> {
  const nodes: ListNode<T>[] = [];
  for (let term = head; ; ) {
    if (graph.isLiteral(term)) return { nodes, end: { at: 'literal', term } };
    if (term.value === RDF_NIL) return { nodes, end: { at: 'nil' } };
    const key = graph.key ? graph.key(term) : term.value;
    if (walked.has(key)) return { nodes, end: { at: 'walked', term } };
    walked.add(key);
    const firsts = graph.objects(term, RDF_FIRST);
    const rests = graph.objects(term, RDF_REST);
    const node = { node: term, firsts, rests };
    nodes.push(node);
    reached?.(node);
    const [next] = rests;
    if (next === undefined) return { nodes, end: { at: 'open' } };
    term = next;
  }
}

/**
 * Why a walked list is not a well-formed RDF list, at the first place in the walk: a node without
 * exactly one `rdf:first` and one `rdf:rest`, a literal where a node should be, or a cycle. A list
 * that ends at `rdf:nil` and whose every node has one of each has none.
 */
export type ListDefect<T> =
  | { readonly kind: 'malformed'; readonly node: T }
  | { readonly kind: 'literal'; readonly term: T }
  | { readonly kind: 'cycle' };

export function listDefect<T>(walk: ListWalk<T>): ListDefect<T> | undefined {
  const malformed = walk.nodes.find(
    ({ firsts, rests }) => firsts.length !== 1 || rests.length !== 1,
  );
  if (malformed) return { kind: 'malformed', node: malformed.node };
  if (walk.end.at === 'literal') return { kind: 'literal', term: walk.end.term };
  if (walk.end.at === 'walked') return { kind: 'cycle' };
  return undefined;
}

/** The members of a walked list: the first `rdf:first` of each node that has one. */
export function listMembers<T>(walk: ListWalk<T>): T[] {
  return walk.nodes.flatMap(({ firsts }) => firsts.slice(0, 1));
}
