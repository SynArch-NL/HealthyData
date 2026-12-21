import {
  Edge,
  factory,
  type GraphEdge,
  type GraphPath,
  type PathStep,
  pointerAt,
  type StepMethod,
  type StepPtr,
  type Term,
} from './engine';
import { sha256 } from './report';

// HD evaluates the repetition paths, sh:zeroOrMorePath and sh:oneOrMorePath, itself (#194). grapoi,
// through which the engine follows a path, keeps a node once for each route that reaches it on a
// level, so that the routes double with each diamond of the data, and it copies everything it has
// found on each level, which makes a chain quadratic. Here a step walks the nodes level by level,
// with one set of the nodes it has reached for all paths of the pointer: each node is reached
// once, and followed once.

// The identity of a term, as the engine tells terms apart.
const keyOf = (term: Term) =>
  JSON.stringify([term.termType, term.value, term.language || '', term.datatype?.value || '']);

const REPETITION_FIELDS: ReadonlySet<string> = new Set([
  'quantifier',
  'start',
  'end',
  'predicates',
]);
const POSITIONS: ReadonlySet<unknown> = new Set(['subject', 'object']);

/**
 * Whether the instruction is a repetition step, as the engine parses one (parsePath) and as it
 * resolves subclasses. A repetition step with anything else ends the validation rather than be
 * evaluated in another way.
 */
function isRepetition(
  instruction: Readonly<Record<string, unknown>>,
): instruction is PathStep & Readonly<Record<string, unknown>> {
  const { quantifier, start, end, predicates } = instruction;
  if (quantifier !== 'zeroOrMore' && quantifier !== 'oneOrMore') return false;
  if (
    Object.keys(instruction).some((field) => !REPETITION_FIELDS.has(field)) ||
    !POSITIONS.has(start) ||
    !POSITIONS.has(end) ||
    !Array.isArray(predicates)
  )
    throw new Error(
      'A repetition step that HD does not evaluate: ' + Object.keys(instruction).join(', '),
    );
  return true;
}

// The digest of a term, worked out once for each term object. The mark and the step's sets of nodes
// use it: paths that share an edge share its terms, so a long IRI is read once, however many paths
// of the pointer lead through it or end at it.
const digests = new WeakMap<Term, string>();
function digestOf(term: Term): string {
  let digest = digests.get(term);
  if (digest === undefined) {
    digest = sha256(keyOf(term));
    digests.set(term, digest);
  }
  return digest;
}

/**
 * The mark of a step from a pointer: a term made from the step and from every path of the pointer,
 * so that two steps have one mark only when grapoi would give them the same paths. It combines the
 * digests of the terms, so its text grows with the number of terms on the paths, not their length.
 */
function markOf(step: PathStep, paths: readonly GraphPath[]): Term {
  const quads = (path: GraphPath) =>
    [...path.quads()].map((q) => [q.subject, q.predicate, q.object].map(digestOf).join(' '));
  return factory.blankNode(
    sha256(
      JSON.stringify([
        step.quantifier,
        step.start,
        step.end,
        step.predicates.map(digestOf),
        paths.map((path) => [digestOf(path.term!), quads(path)]),
      ]),
    ),
  );
}

/**
 * A step of a path: a repetition step as SHACL defines it, every other step as grapoi takes it.
 * `sh:zeroOrMorePath` reaches the nodes where the paths of the pointer are and every node that one
 * or more edges lead to from them; `sh:oneOrMorePath` only the latter, so a node where a path is
 * only when a cycle leads back to it.
 *
 * The step makes a path for each path of the pointer, for a zero-or-more step, and for each node
 * that a walk reaches first: the path of the pointer it starts from, an edge of the mark from that
 * node to itself, and the edge that reached the node. The engine tells validations apart by the
 * paths of their value (`contextId` in report.ts), and replays the results of a validation it has
 * made only in part (#102). So these paths let two validations share one only where grapoi's paths
 * would too, and their length does not grow with the route.
 */
export function takeStep(
  this: StepPtr,
  instruction: Readonly<Record<string, unknown>>,
  own: StepMethod,
): StepPtr {
  if (!isRepetition(instruction) || this.ptrs.some((path) => path.term === null))
    return own.call(this, instruction);
  const { start, end, predicates } = instruction;
  const zero = instruction.quantifier === 'zeroOrMore';
  const mark = markOf(instruction, this.ptrs);
  const reached = new Set<string>(),
    followed = new Set<string>();
  const paths: GraphPath[] = [];
  for (const from of this.ptrs) {
    const node = from.term!,
      key = digestOf(node);
    const marked = from.extend(
      new Edge({ dataset: from.dataset, start, end, quad: factory.quad(node, mark, node) }),
    );
    if (zero) {
      paths.push(marked);
      reached.add(key);
    }
    for (let level = [{ node, key }]; level.length; ) {
      const next: typeof level = [];
      for (const each of level) {
        if (followed.has(each.key)) continue;
        followed.add(each.key);
        for (const predicate of predicates)
          for (const quad of from.dataset.match(
            start === 'subject' ? each.node : null,
            predicate,
            start === 'object' ? each.node : null,
            null,
          )) {
            const term = quad[end],
              termKey = digestOf(term);
            if (reached.has(termKey)) continue;
            reached.add(termKey);
            const edge: GraphEdge = new Edge({ dataset: from.dataset, start, end, quad });
            paths.push(marked.extend(edge));
            next.push({ node: term, key: termKey });
          }
      }
      level = next;
    }
  }
  return pointerAt(this, paths);
}
