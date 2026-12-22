import { createHash } from 'node:crypto';

import { percentEncodeRefused } from '../../../domain/lexical/uri';
import type { ShapeValidationError } from '../validation.types';
import { RDF_NAMESPACE, SHACL_NAMESPACE as SH, XSD_NAMESPACE } from '../shacl.constants';
import {
  type EngineContext,
  type EngineReport,
  type EngineResult,
  type EngineShape,
  factory,
  type PathStep,
  type Term,
  toNT,
} from './engine';

// The report of a validation: its results as HD returns them, in a fixed order, within the limits
// of the report (#129, #222), and the names of the nodes of the shapes' lists and paths in it. The
// results of the validations of a run, which the validations that reach a shape share (#102).

/**
 * The `code` of a report result, by the local name of its SHACL constraint component without
 * `ConstraintComponent`. A component that is not listed reports `<name>Violation`, for example
 * `PatternViolation`; `TargetClassMismatch` is the legacy explicit route's own code. It is the one
 * list (docs/api/api-layer.md lists the codes).
 */
export const REPORT_CODES = {
  MinCount: 'MinCountViolation',
  MaxCount: 'MaxCountViolation',
  Class: 'ClassMismatch',
  Datatype: 'DatatypeMismatch',
  NodeKind: 'NodeKindMismatch',
  In: 'InViolation',
} as const;

/**
 * The length of a report's results as JSON, at most: SHACL_MAX_REPORT_RESULTS bounds their number,
 * this their size, since a shape's sh:message and an IRI have no limit of their own.
 */
export const REPORT_MAX_CHARACTERS = 4_000_000;

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** A text of the report, with its length as JSON without the quotes. */
export interface Field<T = string> {
  readonly text: T;
  readonly size: number;
}

// The IRI of a term as the caller knows it: a node of the shapes' lists and paths is a blank node
// to the engine, labelled by a hash of its IRI (see shapeStructure); refusals, reports and filters
// use the IRI. labels has the IRI of each label in the current validation.
let labels = new Map<string, Field>();
// What is worked out for a term, path, list or shape of the current validation, once for each and
// not for each result that names it, and for a value that is a text, such as a pattern. An IRI,
// value or message can have millions of characters, and a result that does not fit in the report is
// tried again for each result above it (#222).
let facts = new WeakMap<object, Record<string, unknown>>();
let texts = new Map<string, Map<unknown, unknown>>();

/** Starts a validation whose nodes of the shapes' lists and paths are `iris`. */
export function beginReport(iris: Iterable<string>): void {
  labels = new Map([...iris].map((iri) => [sha256(iri), field(iri)]));
}

/** Ends a validation: its shapes stay for the next, but what is known of them is of this one. */
export function endReport(): void {
  facts = new WeakMap();
  texts = new Map();
}

export const iriOf = (label: string) => labels.get(label)?.text ?? label;
export const nameOf = (term: Term) =>
  term.termType === 'BlankNode' ? iriOf(term.value) : term.value;

function once<O, T>(object: O, name: string, make: (object: O) => T): T {
  if (object === null || typeof object !== 'object') {
    let known = texts.get(name);
    if (!known) texts.set(name, (known = new Map()));
    if (!known.has(object)) known.set(object, make(object));
    return known.get(object) as T;
  }
  let known = facts.get(object);
  if (!known) facts.set(object, (known = {}));
  return (known[name] ??= make(object)) as T;
}

// A property path in SPARQL's property path syntax, with full IRIs: ^<p> for sh:inversePath, <p>*,
// <p>+ and <p>? for the repeated paths, (<p>|<q>) for sh:alternativePath, a sequence joined by /. A
// path of one predicate stays the bare IRI. The engine has a step per member of a sequence
// (parsePath). Each IRI is percent-encoded as the rdfTerm of an IRI is (ADR 0009), so that one
// stored before the IRI grammar, with a > or a space, cannot end its term or the path (#237).
function pathText(steps: readonly PathStep[]): string {
  const [first] = steps;
  if (
    steps.length === 1 &&
    first!.predicates.length === 1 &&
    first!.quantifier === 'one' &&
    first!.start === 'subject'
  )
    return percentEncodeRefused(first!.predicates[0]!.value);
  const quantifiers = { one: '', zeroOrMore: '*', oneOrMore: '+', zeroOrOne: '?' };
  return steps
    .map((step) => {
      const predicates = step.predicates.map((p) => '<' + percentEncodeRefused(p.value) + '>');
      const operand = predicates.length > 1 ? '(' + predicates.join('|') + ')' : predicates[0];
      return (step.start === 'object' ? '^' : '') + operand + quantifiers[step.quantifier];
    })
    .join('/');
}

// A term as the engine tells terms apart: by kind, value, language and datatype.
function termKey(term: Term): string {
  return [term.termType, term.value, term.language || '', term.datatype?.value || ''].join(' ');
}

// A text in a sort key or an identity: a long one by its start and a hash. Only a long one is kept,
// as there can be as many terms as the data has, and as a new text: a slice would keep the whole
// one.
const LONG = 300;
const brief = (text: string) =>
  text.length > LONG ? [text.slice(0, LONG), sha256(text)].join('') : text;
const briefOf = (term: Term, name: string, text: (term: Term) => string) =>
  nameOf(term).length + (term.language?.length || 0) + (term.datatype?.value.length || 0) > LONG
    ? once(term, name, () => brief(text(term)))
    : text(term);
const idOf = (term: Term) => briefOf(term, 'id', toNT);

/**
 * The text by which the engine knows each pair of a shape and a focus node, and each result: their
 * terms and the quads of the value's paths. With a long IRI, those of a thousand results are more
 * than the heap holds.
 */
export function contextId(
  this: EngineContext,
  { shape = this.shape }: { shape?: EngineShape } = {},
) {
  const paths = (this.valuePaths || []).map(
    (path) =>
      '{' +
      (path
        ? [...path.quads()]
            .map((quad) => [quad.subject, quad.predicate, quad.object].map(idOf).join(' '))
            .join(' . ')
        : '') +
      '}',
  );
  return idOf(shape.ptr.term) + ' - ' + idOf(this.focusNode.term) + ' - {' + paths.join(' ') + '}';
}

// A text of the report, with its length as JSON without the quotes. One that is longer than the
// report fits nowhere, and is not looked at. The text of a message is only made for a result that
// is kept.
const field = (text: string): Field => ({
  text,
  size: text.length > REPORT_MAX_CHARACTERS ? Infinity : JSON.stringify(text).length - 2,
});
const total = (parts: readonly Field[]) => parts.reduce((sum, part) => sum + part.size, 0);
const textOf = (parts: readonly Field[]) => parts.map((part) => part.text).join('');
const nameField = (term: Term) => once(term, 'name', () => field(nameOf(term)));
// A text as the report has it, in parts: an IRI in place of each label of a node of the shapes'
// lists and paths. _:<label>, as the engine writes a term, becomes <IRI>, and a bare label, as a
// member of a list, the IRI alone. A label can follow any character, a hexadecimal one included, so
// a label can end at each position with 64 of them before it.
function named(text: string): Field[] {
  if (!labels.size || text.length > REPORT_MAX_CHARACTERS) return [field(text)];
  const parts: Field[] = [];
  let from = 0,
    digits = 0;
  for (let end = 1; end <= text.length; end++) {
    const code = text.charCodeAt(end - 1);
    digits = (code >= 48 && code <= 57) || (code >= 97 && code <= 102) ? digits + 1 : 0;
    const start = end - 64,
      label = digits >= 64 ? labels.get(text.slice(start, end)) : undefined;
    if (label === undefined) continue;
    const term = start - 2 >= from && text.startsWith('_:', start - 2);
    parts.push(field(text.slice(from, term ? start - 2 : start) + (term ? '<' : '')), label);
    from = end;
    digits = 0;
    if (term) parts.push(field('>'));
  }
  return [...parts, field(text.slice(from))];
}
// A value as a message shows it: a term in N-Triples, a list by the values of its terms.
const valueParts = (value: unknown): Field[] =>
  (value as { termType?: unknown } | null | undefined)?.termType
    ? once(value as Term, 'value', (term) =>
        term.value.length > REPORT_MAX_CHARACTERS ? [field(term.value)] : named(toNT(term)),
      )
    : Array.isArray(value)
      ? once(value as Term[], 'value', (terms) =>
          terms.flatMap((term, i) => [...(i ? [field(', ')] : []), ...named(term.value)]),
        )
      : named(String(value));
const valueSize = (value: unknown) => once(value, 'size', () => total(valueParts(value)));
// The messages of a constraint before its values go in: those of its shape, else its own, else
// those of its component, as the engine chooses them. The engine gives its own with a shape that
// has none, and as they are without arguments.
function templatesOf(result: EngineResult): readonly Term[] {
  const { shape, args } = result,
    values = { ...args };
  if (shape.message.length) return shape.message;
  for (const name of Object.keys(args)) delete args[name];
  // Enough of a shape for the engine to give the constraint's own messages.
  result.shape = {
    message: [],
    ptr: { node: () => ({ out: () => ({ terms: [] }) }) },
  } as unknown as EngineShape;
  const own = result.message;
  result.shape = shape;
  Object.assign(args, values);
  return own.length
    ? own
    : shape.ptr.node([result.constraintComponent]).out([factory.namedNode(SH + 'message')]).terms;
}
/** A message in parts: texts, and the number of a value where one goes. */
type MessagePart = Field | number;
// A message in parts, with the number of a value where one goes: at the first {$name} and the first
// {?name} of each, as the engine does. The engine's own way with them is not used: it takes $$ or
// {?name} in a value as instructions (#220), and makes and keeps a text for each result.
function messageParts(text: string, names: readonly string[]): MessagePart[] {
  const places = names
    .flatMap((name, i) =>
      ['{$' + name + '}', '{?' + name + '}'].map((placeholder) => ({
        at: text.indexOf(placeholder),
        length: placeholder.length,
        i,
      })),
    )
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at);
  const parts: MessagePart[] = [];
  let from = 0;
  for (const { at, length, i } of places) {
    parts.push(...named(text.slice(from, at)), i);
    from = at + length;
  }
  return [...parts, ...named(text.slice(from))];
}
// A message, with the length of its text and the number of places of each value.
function messageOf(text: string, names: readonly string[]) {
  const parts = messageParts(text, names),
    places = names.map(() => 0);
  let size = 0;
  for (const part of parts) typeof part === 'number' ? places[part]!++ : (size += part.size);
  return { parts, size, places };
}
// The message of a result: all messages of its constraint, joined. They are the same for each
// constraint of a shape and component, but for the values: so the length of a message is that of
// its text, and for each value its length times its places. A value can differ for each result.
function messageField(result: EngineResult, fallback: string): Field {
  const names = Object.keys(result.args),
    values = Object.values(result.args);
  const key = [result.constraintComponent.value, ...names].join(' ');
  const {
    messages,
    size: fixed,
    places,
  } = once(result.shape, key, () => {
    const messages = templatesOf(result).map((term) =>
      once(term, key, () => messageOf(term.value, names)),
    );
    const places = names.map((_, i) =>
      messages.reduce((sum, message) => sum + message.places[i]!, 0),
    );
    return {
      messages,
      size: messages.reduce(
        (sum, message) => sum + message.size,
        2 * Math.max(0, messages.length - 1),
      ),
      places,
    };
  });
  const size = places.reduce(
    (sum, count, i) => (count ? sum + count * valueSize(values[i]) : sum),
    fixed,
  );
  const partsOf = (parts: readonly MessagePart[]) =>
    parts.flatMap((part) => (typeof part === 'number' ? valueParts(values[part]) : part));
  return size
    ? {
        size,
        get text() {
          return messages.map(({ parts }) => textOf(partsOf(parts))).join('; ');
        },
      }
    : field(fallback);
}

/**
 * How much the report may still hold: `left` results, nested details included, and `characters`
 * of their JSON, since a shape's sh:message or an IRI can be long. A result that does not fit is
 * left out, and the report is marked truncated.
 */
export interface Budget {
  left: number;
  characters: number;
  truncated: boolean;
}

/** A budget for a report of at most `results` results. */
export const budgetOf = (results: number): Budget => ({
  left: results,
  characters: REPORT_MAX_CHARACTERS,
  truncated: false,
});

/** A result as the report has it, or nothing when it does not fit in the budget. */
export function serialize(result: EngineResult, budget: Budget): ShapeValidationError | undefined {
  const component = result.constraintComponent.value;
  const name = component.slice(SH.length).replace('ConstraintComponent', '');
  const parameter = (key: string, text = nameOf) => {
    const { term } = result.shape.ptr.out([factory.namedNode(SH + key)]);
    return term && once(term, key, () => field(text(term)));
  };
  const datatype = (term: Term) =>
    term.value.replace(XSD_NAMESPACE, 'xsd:').replace(RDF_NAMESPACE, 'rdf:');
  const shape = nameField(result.shape.ptr.term),
    focusNode = nameField(result.focusNode.term),
    value = result.value?.term;
  const fields: Record<string, Field<string | number> | undefined> = {
    code: field(REPORT_CODES[name as keyof typeof REPORT_CODES] || name + 'Violation'),
    shapeId: shape,
    sourceShape: shape,
    subject: focusNode,
    focusNode,
    constraintComponent: field(component),
    severity: nameField(result.severity),
  };
  if (result.path?.length) fields.path = once(result.path, 'path', (path) => field(pathText(path)));
  if (['MinCount', 'MaxCount'].includes(name)) {
    const count = new Set(
      result.focusNode.executeAll(result.path!).terms.map((term) => briefOf(term, 'key', termKey)),
    ).size;
    fields.actualCount = { text: count, size: String(count).length - 2 };
  }
  if (name === 'Class') fields.expectedClass = parameter('class');
  if (name === 'Datatype') {
    fields.expectedDatatype = parameter('datatype', datatype);
    fields.actualDatatype =
      value?.datatype && once(value.datatype, 'datatype', (term) => field(datatype(term)));
  }
  if (name === 'NodeKind') {
    fields.expectedNodeKind = parameter('nodeKind', (term) => term.value.replace(SH, 'sh:'));
    fields.actualNodeKind = field(
      value?.termType === 'NamedNode'
        ? 'iri'
        : value?.termType === 'BlankNode'
          ? 'blank'
          : 'literal',
    );
  }
  fields.message = messageField(result, 'SHACL ' + name + ' constraint failed');
  const own = Object.entries(fields).filter((entry): entry is [string, Field<string | number>] =>
    Boolean(entry[1]),
  );
  // {"key":"text",…,"details":[]} and the comma before the result in its list: six characters
  // around each field, and 15 more.
  const size = own.reduce((sum, [key, text]) => sum + key.length + text.size + 6, 15);
  if (budget.left <= 0 || size > budget.characters) {
    budget.truncated = true;
    return undefined;
  }
  budget.left--;
  budget.characters -= size;
  const details: ShapeValidationError[] = [];
  for (const nested of inOrder(detailsOf(result))) {
    const kept = serialize(nested, budget);
    if (!kept) break;
    details.push(kept);
  }
  // The fields that the component has, as ShapeValidationError names them.
  return {
    ...(Object.fromEntries(own.map(([key, { text }]) => [key, text])) as object),
    details,
  } as ShapeValidationError;
}

/** Results in the order of the report, with the key that orders each and its place before. */
interface Sorted {
  readonly results: readonly EngineResult[];
  readonly keys: readonly string[];
  /** Where each result was before the sort, or its rank among the results of a report. */
  readonly at: readonly number[];
  /** The number of results: of a merge, also those it has not given yet (see {@link Merge}). */
  readonly size: number;
}
/** A list of results in the order of the report, whose results rank from `base` on. */
interface List {
  readonly sorted: Sorted;
  readonly base: number;
}
/**
 * Lists of results, which the report reads as one: as all their results in the order of their
 * ranks, sorted (see {@link inOrder}).
 */
export type Listing = readonly List[];

// Results in a fixed order (focus node, shape, path, component, then the value, which only orders
// them and is not reported), so that a cut report keeps the same results whichever order the engine
// found them in, in full and in incremental validation. Texts that are the same for LONG characters
// have the order of their hashes. Results with the same key keep the order of their ranks, or of
// their places.
function sortedOf(results: readonly EngineResult[], ranks?: readonly number[]): Sorted {
  const path = (steps: readonly PathStep[] | null) =>
    steps?.length ? once(steps, 'order', () => brief(pathText(steps))) : '';
  const key = (r: EngineResult) =>
    [
      briefOf(r.focusNode.term, 'order', nameOf),
      briefOf(r.shape.ptr.term, 'order', nameOf),
      path(r.path),
      r.constraintComponent.value,
      r.value ? briefOf(r.value.term, 'key', termKey) : '',
    ].join(' ');
  const keyed = results
    .map((r, i): [string, number] => [key(r), i])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return {
    results: keyed.map(([, i]) => results[i]!),
    keys: keyed.map(([k]) => k),
    at: keyed.map(([, i]) => (ranks ? ranks[i]! : i)),
    size: keyed.length,
  };
}
// The own results of a report, sorted once.
const sorted = (results: readonly EngineResult[]): Sorted =>
  once(results, 'sorted', () => sortedOf(results));

/**
 * A merge of lists of results, sorted: their results by their keys and, for the same key, by their
 * ranks. It gives them as they are read, each once, and reads of each list as far as it gives
 * them. A list may be a merge itself: a merge whose next result needs the next one of such a list
 * has that list give it first, one after another, without a call for each.
 */
class Merge implements Sorted {
  readonly results: EngineResult[] = [];
  readonly keys: string[] = [];
  readonly at: number[] = [];
  readonly size: number;
  private readonly lists: readonly List[];
  // Of each list, the place of its first result that the merge has not given.
  private readonly next: number[];
  // The lists that have results left, the one with the next result first; until the first result,
  // none.
  private heap: number[] | undefined;
  // Whether the list of the last result has to take its place again, by its next result.
  private moved = false;

  constructor(listing: Listing) {
    this.lists = listing.filter((list) => list.sorted.size > 0);
    this.next = this.lists.map(() => 0);
    this.size = this.lists.reduce((sum, list) => sum + list.sorted.size, 0);
  }

  upTo(i: number): void {
    const waiting: Merge[] = [];
    while (this.results.length <= i && this.results.length < this.size) {
      waiting.push(this);
      while (waiting.length > 0) {
        const merge = waiting.at(-1)!;
        const first = merge.waitsFor();
        if (first) waiting.push(first);
        else merge.give(), waiting.pop();
      }
    }
  }

  // A merge whose next result this one needs and that has not given it, or none.
  private waitsFor(): Merge | undefined {
    const { lists, next } = this;
    const missing = (list: number) => {
      const { sorted } = lists[list]!;
      return sorted instanceof Merge && sorted.results.length <= next[list]! ? sorted : undefined;
    };
    if (!this.heap) {
      for (let list = 0; list < lists.length; list++) {
        const merge = missing(list);
        if (merge) return merge;
      }
      this.heap = lists.map((_, i) => i);
      for (let i = (this.heap.length >> 1) - 1; i >= 0; i--) this.down(i);
      return undefined;
    }
    if (!this.moved) return undefined;
    const heap = this.heap,
      list = heap[0]!;
    if (next[list] === lists[list]!.sorted.size) {
      const last = heap.pop()!;
      if (heap.length > 0) heap[0] = last;
    } else {
      const merge = missing(list);
      if (merge) return merge;
    }
    this.moved = false;
    if (heap.length > 0) this.down(0);
    return undefined;
  }

  // Gives the next result, once each list has its next one.
  private give(): void {
    const list = this.heap![0]!;
    const { sorted, base } = this.lists[list]!;
    const i = this.next[list]!++;
    this.results.push(sorted.results[i]!);
    this.keys.push(sorted.keys[i]!);
    this.at.push(base + sorted.at[i]!);
    this.moved = true;
  }

  private before(a: number, b: number): boolean {
    const x = this.lists[a]!,
      y = this.lists[b]!;
    const i = this.next[a]!,
      j = this.next[b]!;
    const p = x.sorted.keys[i]!,
      q = y.sorted.keys[j]!;
    return p < q || (p === q && x.base + x.sorted.at[i]! < y.base + y.sorted.at[j]!);
  }

  private down(from: number): void {
    const heap = this.heap!;
    for (let i = from; ; ) {
      let first = i;
      for (const child of [2 * i + 1, 2 * i + 2])
        if (child < heap.length && this.before(heap[child]!, heap[first]!)) first = child;
      if (first === i) return;
      [heap[i], heap[first]] = [heap[first]!, heap[i]!];
      i = first;
    }
  }
}

/**
 * The results of the lists of `listing`, in the order of the report, as far as they are read: by
 * their keys and, for the same key, by their ranks. A merge of the lists, each sorted.
 */
export function* inOrder(listing: Listing): Generator<EngineResult> {
  const merge = new Merge(listing);
  for (let i = 0; i < merge.size; i++) {
    merge.upTo(i);
    yield merge.results[i]!;
  }
}

/** The results of `listing` that fit in the budget, in the order of the report. */
export function keep(listing: Listing, budget: Budget): ShapeValidationError[] {
  const kept: ShapeValidationError[] = [];
  for (const r of inOrder(listing)) {
    const one = serialize(r, budget);
    if (!one) break;
    kept.push(one);
  }
  return kept;
}

// The results of a run of the validator, shared (#102). A validation of a shape at a focus node,
// with the paths of the value, has a report of its own (see validateShape in validate.ts). Its
// results are those of the shape's own constraints; the validations of the shapes that it reaches
// by sh:property are its parts, which it shares with every other validation that reaches them,
// without a copy of their results. Its distinct results are those of every validation that it
// reaches through its parts, itself included, each once. A constraint that validates a value
// against shapes (sh:node, sh:not, sh:and, sh:or, sh:xone, sh:qualifiedValueShape) holds those
// validations as the details of its result, and the report reads them as far as it keeps them. So
// what a validation that reaches a shape adds does not grow with the results of that shape.

/**
 * A validation of a shape that has ended: the results of the shape's own constraints, the
 * validations that it reached, each with the number of its own results before it, and whether it
 * conforms.
 */
export interface Validation {
  readonly results: readonly EngineResult[];
  readonly parts: readonly Validation[];
  readonly at: readonly number[];
  readonly conforms: boolean;
}
// The validations that a report of a validation that runs, or of a run, shares, by the number of
// its own results before each.
const sharedWith = new WeakMap<EngineReport, { parts: Validation[]; at: number[] }>();
// The details of a result: the validations whose distinct results they are, one after another.
const detailsFrom = new WeakMap<EngineResult, readonly Validation[]>();

/** Shares the results of `validation` with `report`. */
export function share(report: EngineReport, validation: Validation): void {
  if (validation === EMPTY) return;
  let shared = sharedWith.get(report);
  if (!shared) sharedWith.set(report, (shared = { parts: [], at: [] }));
  shared.parts.push(validation);
  shared.at.push(report.results.length);
}

// The severities by which the engine's report does not conform.
const SEVERITIES = new Set(['Violation', 'Warning', 'Info'].map((name) => SH + name));
const NONE: readonly never[] = [];
// A validation without results, which every such validation is: it conforms and shares nothing.
const EMPTY: Validation = { results: NONE, parts: NONE, at: NONE, conforms: true };

/**
 * Ends the validation whose report is `report`, and whose parts have ended. It conforms, as the
 * engine's report counts it, when none of its own results has the severity of a violation, a
 * warning or an info, and its parts conform.
 */
export function settle(report: EngineReport): Validation {
  const { parts, at } = sharedWith.get(report) ?? { parts: NONE, at: NONE };
  if (report.results.length === 0 && parts.length === 0) return EMPTY;
  return {
    results: report.results,
    parts,
    at,
    conforms:
      !report.results.some(
        ({ severity }) => severity.termType === 'NamedNode' && SEVERITIES.has(severity.value),
      ) && parts.every((part) => part.conforms),
  };
}

// Visits the validations that `validation` reaches through its parts, itself first, each once, in
// the order in which a walk of the parts in their order first meets them.
function walk(validation: Validation, visit: (one: Validation) => void): void {
  if (validation.parts.length === 0) return visit(validation);
  const seen = new Set<Validation>(),
    next = [validation];
  while (next.length > 0) {
    const one = next.pop()!;
    if (seen.has(one)) continue;
    seen.add(one);
    visit(one);
    for (let i = one.parts.length - 1; i >= 0; i--) next.push(one.parts[i]!);
  }
}

/**
 * Gives `result` the distinct results of `validations`, one after another, as its details, which
 * the report reads as far as it keeps them. The result's own `results` stay empty; see
 * {@link nestedResults}.
 */
export function setDetails(result: EngineResult, validations: readonly Validation[]): void {
  detailsFrom.set(result, validations);
}

/** The details of a result, all of them: those that setDetails gave it, or else its `results`. */
export function nestedResults(result: EngineResult): readonly EngineResult[] {
  const validations = detailsFrom.get(result);
  return validations ? distinctOf(validations) : result.results;
}

// The distinct results of each validation, one validation after another, each in the order in
// which the results came to the validation and its parts.
function distinctOf(validations: readonly Validation[]): EngineResult[] {
  const all: EngineResult[] = [];
  for (const validation of validations) {
    const seen = new Set([validation]);
    const path = [{ validation, part: 0, result: 0 }];
    while (path.length > 0) {
      const step = path.at(-1)!;
      const { results, parts, at } = step.validation;
      const part = parts[step.part];
      for (const to = part ? at[step.part]! : results.length; step.result < to; step.result++)
        all.push(results[step.result]!);
      step.part++;
      if (!part) path.pop();
      else if (!seen.has(part)) {
        seen.add(part);
        path.push({ validation: part, part: 0, result: 0 });
      }
    }
  }
  return all;
}

// The own results of each validation that `validation` reaches, as lists in the order of the
// report, one after another, each with the number of results before it; a validation without
// results gives none.
const reachedLists = (validation: Validation) =>
  once(validation, 'lists', () => {
    const lists: List[] = [];
    let base = 0;
    walk(validation, (one) => {
      if (one.results.length > 0) lists.push({ sorted: sorted(one.results), base });
      base += one.results.length;
    });
    return { lists, size: base };
  });

// The details of a result, as lists in the order of the report: of each validation that setDetails
// gave it, the own results of each validation that it reaches, or else the result's own details.
function detailsOf(result: EngineResult): Listing {
  const validations = detailsFrom.get(result);
  if (!validations) return [{ sorted: sorted(result.results), base: 0 }];
  if (validations.length === 1) return reachedLists(validations[0]!).lists;
  const lists: List[] = [];
  let base = 0;
  for (const validation of validations) {
    const reached = reachedLists(validation);
    for (const list of reached.lists) lists.push({ sorted: list.sorted, base: base + list.base });
    base += reached.size;
  }
  return lists;
}

/** The two kinds of results of a report: the violations, which it keeps first, and the others. */
const KINDS = ['violations', 'others'] as const;
type Kind = (typeof KINDS)[number];
const kindOf = (r: EngineResult): Kind =>
  r.severity.value === SH + 'Violation' ? 'violations' : 'others';

/** The results of the runs of the validator, as the report reads them: see {@link runResults}. */
export interface RunResults {
  /** Takes a run that has ended, by its report, and keeps of it what the report reads. */
  add(report: EngineReport): void;
  /** The violations and the others, as lists that the report reads in its order. */
  lists(): { readonly violations: Listing; readonly others: Listing };
}

/**
 * The results of the runs of the validator, of the focus node `subject` or of all, in the order of
 * the report: each run's own results, and for each validation of a root shape at a target the
 * distinct results that it reaches, one after another, as the runs gave them. A validation that
 * more than one of those reaches gives its results for each, and the report lists it once, as a
 * block that each of them refers to (see {@link walksOf}). A run is taken when it has ended: what
 * the report reads of it is kept, and its validations are not.
 */
export function runResults(subject: string | undefined): RunResults {
  const relevant = (r: EngineResult) => !subject || nameOf(r.focusNode.term) === subject;
  // The results of each validation that a walk lists for the first time, by their ranks; and lists
  // of their own: of a validation that a walk lists again, and of a block.
  const first = { violations: [] as EngineResult[], others: [] as EngineResult[] };
  const ranks = { violations: [] as number[], others: [] as number[] };
  const more = { violations: [] as List[], others: [] as List[] };
  let rank = 0;
  // The relevant results of a validation, by kind, each with its place among them, sorted once.
  const own = (results: readonly EngineResult[]) =>
    once(results, 'own', () => {
      const all = subject ? results.filter(relevant) : results;
      const of = (kind: Kind) => {
        const places: number[] = [];
        all.forEach((r, i) => kindOf(r) === kind && places.push(i));
        return sortedOf(
          places.map((i) => all[i]!),
          places,
        );
      };
      return { violations: of('violations'), others: of('others'), size: all.length };
    });
  const count = (results: readonly EngineResult[]) =>
    subject ? once(results, 'relevant', () => results.filter(relevant).length) : results.length;

  function add(report: EngineReport): void {
    const met = new Set<readonly EngineResult[]>();
    const list = (results: readonly EngineResult[]) => {
      if (results.length === 0) return;
      if (!met.has(results)) {
        met.add(results);
        for (const r of results) {
          if (!relevant(r)) continue;
          const kind = kindOf(r);
          first[kind].push(r);
          ranks[kind].push(rank++);
        }
        return;
      }
      const lists = own(results);
      for (const kind of KINDS)
        if (lists[kind].size > 0) more[kind].push({ sorted: lists[kind], base: rank });
      rank += lists.size;
    };
    list(report.results);
    const roots = sharedWith.get(report)?.parts ?? NONE;
    if (roots.length === 0) return;
    const walks = walksOf(roots, (validation) => count(validation.results), own);
    // The validations that the walks of the earlier roots listed, and the blocks that each lists,
    // with the rank of their first result.
    const old = new Set<Validation>();
    const placed: { readonly block: Block; readonly base: number }[] = [];
    for (const root of roots) {
      // A walk from a validation without parts lists its own results only, and needs no number.
      if (root.parts.length === 0) {
        list(root.results);
        continue;
      }
      const listed: Validation[] = [];
      walks.list([root], walks.shared(old), (one) => {
        if (!isBlock(one)) {
          listed.push(one);
          list(one.results);
          return;
        }
        placed.push({ block: one, base: rank });
        rank += one.size;
      });
      for (const one of listed) old.add(one);
    }
    for (const { block, base } of placed) {
      const merge = walks.mergeOf(block);
      for (const kind of KINDS) {
        const list = merge[kind];
        if (list) more[kind].push({ sorted: list.sorted, base: base + list.base });
      }
    }
  }

  return {
    add,
    lists() {
      const listing = (kind: Kind): Listing =>
        first[kind].length + more[kind].length === 0
          ? []
          : [{ sorted: sortedOf(first[kind], ranks[kind]), base: 0 }, ...more[kind]];
      return { violations: listing('violations'), others: listing('others') };
    },
  };
}

// A block: what walk() lists from a validation, made once, for a validation that the walks of
// more than one validation of a root shape can reach. After the validation's own results, its
// items, in the order of the walk, each with the number of results before it: a validation whose
// own results the walk lists, or a block that it lists whole. `size` counts the results.
interface Block {
  readonly validation: Validation;
  readonly items: readonly { readonly one: Validation | Block; readonly offset: number }[];
  readonly size: number;
}
const isBlock = (one: Validation | Block): one is Block => 'items' in one;

// Numbers in ranges: sorted, apart, each from `starts[i]` to `ends[i]`.
interface Ranges {
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}
// The first range of `ranges` that ends at `number` or after it.
function rangeFrom(ranges: Ranges, number: number): number {
  let low = 0,
    high = ranges.ends.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ranges.ends[middle]! < number) low = middle + 1;
    else high = middle;
  }
  return low;
}
// The numbers of all of `lists`, as ranges.
function union(lists: readonly Ranges[]): Ranges {
  const all: [number, number][] = [];
  for (const ranges of lists)
    for (let i = 0; i < ranges.starts.length; i++) all.push([ranges.starts[i]!, ranges.ends[i]!]);
  all.sort((x, y) => x[0] - y[0]);
  const starts: number[] = [],
    ends: number[] = [];
  for (const [start, end] of all)
    if (ends.length > 0 && start <= ends.at(-1)! + 1)
      ends[ends.length - 1] = Math.max(ends.at(-1)!, end);
    else starts.push(start), ends.push(end);
  return { starts, ends };
}

// A range of a RangeSet: a node of its tree, by `start`.
interface Span {
  start: number;
  end: number;
  left: Span | undefined;
  right: Span | undefined;
}

// Splays the tree `top` at `start` (Sleator and Tarjan, top-down): the range with that start, or
// else the last range on the way to it, the one right before or right after it, becomes the top.
// `less` and `more` collect the ranges before and after it, under `sides`.
function splay(top: Span, start: number): Span {
  const sides: Span = { start: 0, end: 0, left: undefined, right: undefined };
  let less = sides,
    more = sides;
  for (;;) {
    if (start < top.start) {
      if (!top.left) break;
      if (start < top.left.start) {
        const left: Span = top.left;
        top.left = left.right;
        left.right = top;
        top = left;
        if (!top.left) break;
      }
      more.left = top;
      more = top;
      top = top.left;
    } else if (start > top.start) {
      if (!top.right) break;
      if (start > top.right.start) {
        const right: Span = top.right;
        top.right = right.left;
        right.left = top;
        top = right;
        if (!top.right) break;
      }
      less.right = top;
      less = top;
      top = top.right;
    } else break;
  }
  less.right = top.left;
  more.left = top.right;
  top.left = sides.right;
  top.right = sides.left;
  return top;
}

/**
 * Numbers in ranges that are apart, to which ranges are added: a splay tree of the ranges by their
 * starts. Adding a range, and finding whether it holds a number or a number of a range, take
 * amortised logarithmic time in the number of its ranges, besides the ranges that an added one
 * meets, which leave the tree. Nothing is copied for an added range. The ranges that it is made
 * with stay as they are until it is asked more than whether it holds a number.
 */
class RangeSet {
  // The ranges that it was made with, until its tree is built from them.
  private ranges: Ranges | undefined;
  private top: Span | undefined;
  // The number of ranges.
  private size: number;

  constructor(ranges: Ranges) {
    this.ranges = ranges;
    this.size = ranges.starts.length;
  }

  // The tree of the ranges that it was made with, built once it is needed.
  private grow(): void {
    const ranges = this.ranges;
    if (!ranges) return;
    const tree = (low: number, high: number): Span | undefined => {
      if (low > high) return undefined;
      const middle = (low + high) >> 1;
      const left = tree(low, middle - 1);
      return {
        start: ranges.starts[middle]!,
        end: ranges.ends[middle]!,
        left,
        right: tree(middle + 1, high),
      };
    };
    this.top = tree(0, ranges.starts.length - 1);
    this.ranges = undefined;
  }

  // The range with the greatest start at `number` or below it, at the top; without one, the first
  // range is at the top.
  private before(number: number): Span | undefined {
    if (!this.top) return undefined;
    let top = splay(this.top, number);
    if (top.start > number && top.left) {
      const below = splay(top.left, Infinity);
      top.left = undefined;
      below.right = top;
      top = below;
    }
    this.top = top;
    return top.start <= number ? top : undefined;
  }

  // The range with the least start above `number`, at the top.
  private after(number: number): Span | undefined {
    const span = this.before(number);
    if (!span) return this.top;
    if (!span.right) return undefined;
    const above = splay(span.right, -Infinity);
    span.right = undefined;
    above.left = span;
    this.top = above;
    return above;
  }

  // The ranges in their order, for a set that has no more ranges than the one it is compared with.
  private spans(): Span[] {
    const all: Span[] = [],
      next: Span[] = [];
    for (let span = this.top; span || next.length > 0; ) {
      for (; span; span = span.left) next.push(span);
      const one = next.pop()!;
      all.push(one);
      span = one.right;
    }
    return all;
  }

  /** Whether it holds `number`. */
  has(number: number): boolean {
    if (this.ranges) {
      const i = rangeFrom(this.ranges, number);
      return i < this.ranges.starts.length && this.ranges.starts[i]! <= number;
    }
    const span = this.before(number);
    return span !== undefined && span.end >= number;
  }

  /** Whether it holds a number of `ranges`. */
  meets(ranges: Ranges): boolean {
    this.grow();
    if (this.size <= ranges.starts.length) {
      for (const { start, end } of this.spans()) {
        const j = rangeFrom(ranges, start);
        if (j < ranges.starts.length && ranges.starts[j]! <= end) return true;
      }
      return false;
    }
    for (let i = 0; i < ranges.starts.length; i++) {
      const span = this.before(ranges.ends[i]!);
      if (span && span.end >= ranges.starts[i]!) return true;
    }
    return false;
  }

  /** The numbers that it and `ranges` both hold, as text. */
  common(ranges: Ranges): string {
    const text: string[] = [];
    const both = (start: number, end: number) => text.push(start + '-' + end);
    this.grow();
    if (this.size <= ranges.starts.length) {
      for (const span of this.spans())
        for (
          let j = rangeFrom(ranges, span.start);
          j < ranges.starts.length && ranges.starts[j]! <= span.end;
          j++
        )
          both(Math.max(span.start, ranges.starts[j]!), Math.min(span.end, ranges.ends[j]!));
      return text.join(',');
    }
    for (let i = 0; i < ranges.starts.length; i++) {
      const start = ranges.starts[i]!,
        end = ranges.ends[i]!;
      const first = this.before(start);
      if (first && first.end >= start) both(start, Math.min(end, first.end));
      for (let span = this.after(start); span && span.start <= end; span = this.after(span.start))
        both(span.start, Math.min(end, span.end));
    }
    return text.join(',');
  }

  /** Adds the numbers from `start` to `end`. */
  addRange(start: number, end: number): void {
    this.grow();
    const span = this.before(end + 1);
    if (!span || span.end < start - 1) {
      this.top = { start, end, left: span, right: span ? span.right : this.top };
      if (span) span.right = undefined;
      this.size++;
      return;
    }
    // `span` and the ranges before it that reach `start - 1` become one.
    let low = Math.min(start, span.start);
    while (span.left) {
      const below = splay(span.left, Infinity);
      if (below.end < start - 1) {
        span.left = below;
        break;
      }
      low = Math.min(low, below.start);
      span.left = below.left;
      this.size--;
    }
    span.start = low;
    span.end = Math.max(end, span.end);
  }

  /** Adds the numbers of `ranges`. */
  add(ranges: Ranges): void {
    for (let i = 0; i < ranges.starts.length; i++)
      this.addRange(ranges.starts[i]!, ranges.ends[i]!);
  }
}

/**
 * The walks of a run's validations of root shapes, as walk() goes from each, and the blocks that
 * they share. Two walks reach one validation only through one that is a part of more than one (a
 * merge), or one that an earlier walk listed. A walk lists such a validation as its block when it
 * has listed nothing that the block holds, and does not go into it; else by its own results. It
 * finds that out by numbers: a walk from the roots numbers each validation after those that it
 * reaches first, so that what a validation reaches has the numbers from the one that the walk
 * numbered first after it met the validation up to its own, and those of what its parts that had
 * numbers by then reach (rangesOf). A walk keeps the numbers of what it has listed of the shared
 * validations in a RangeSet, which can hold a range for each block that the walk took, and which
 * it extends and asks in amortised logarithmic time.
 */
function walksOf(
  roots: readonly Validation[],
  size: (validation: Validation) => number,
  own: (results: readonly EngineResult[]) => Record<Kind, Sorted>,
) {
  // The number of validations of which each is a part. And a number for each: a walk from the
  // roots numbers a validation once it has numbered its parts, so that what it numbers from the
  // moment it meets a validation until it numbers that one is reached by that one. Those have the
  // numbers from `firsts` of its number on to its number.
  const parents = new Map<Validation, number>();
  const numbers = new Map<Validation, number>();
  const firsts: number[] = [];
  let count = 0;
  for (const root of roots) {
    if (numbers.has(root) || root.parts.length === 0) continue;
    // A validation that the walk has met and not numbered reaches the one on top of `next`, so it
    // is not a part of that one (no shape reaches itself).
    const next = [{ one: root, part: 0, first: count }];
    while (next.length > 0) {
      const top = next.at(-1)!;
      const part = top.one.parts[top.part++];
      if (part) {
        parents.set(part, (parents.get(part) ?? 0) + 1);
        if (!numbers.has(part)) next.push({ one: part, part: 0, first: count });
        continue;
      }
      next.pop();
      firsts.push(top.first);
      numbers.set(top.one, count++);
    }
  }
  const merge = (one: Validation) => (parents.get(one) ?? 0) > 1;
  const numberOf = (one: Validation) => numbers.get(one)!;

  // The numbers of what each validation reaches, itself included, as ranges: its own and those of
  // its parts, after those of its parts.
  const reaches = new Map<Validation, Ranges>();
  function rangesOf(start: Validation): Ranges {
    const next = [start];
    while (next.length > 0) {
      const one = next.at(-1)!;
      if (reaches.has(one)) {
        next.pop();
        continue;
      }
      const waiting = next.length;
      for (const part of one.parts) if (!reaches.has(part)) next.push(part);
      if (next.length > waiting) continue;
      next.pop();
      const number = numberOf(one);
      reaches.set(
        one,
        union([
          { starts: [firsts[number]!], ends: [number] },
          ...one.parts.map((part) => reaches.get(part)!),
        ]),
      );
    }
    return reaches.get(start)!;
  }

  // The blocks, each made once, and the number of blocks and walks that refer to each.
  const blocks = new Map<Validation, Block>();
  const references = new Map<Block, number>();
  // What a walk lists from a validation whose block it does not take, by the numbers of what it
  // has listed of what the validation reaches.
  const rests = new Map<Validation, Map<string, readonly (Validation | Block)[]>>();

  // The block of `start`, after those of every validation that it reaches, each after those of its
  // parts.
  function blockOf(start: Validation): Block {
    const next = [start];
    while (next.length > 0) {
      const one = next.at(-1)!;
      if (blocks.has(one)) {
        next.pop();
        continue;
      }
      const waiting = next.length;
      for (const part of one.parts) if (!blocks.has(part)) next.push(part);
      if (next.length > waiting) continue;
      next.pop();
      const items: { one: Validation | Block; offset: number }[] = [];
      let total = size(one);
      list(
        one.parts,
        (part) => blocks.get(part),
        (item) => {
          items.push({ one: item, offset: total });
          total += isBlock(item) ? item.size : size(item);
        },
      );
      blocks.set(one, { validation: one, items, size: total });
    }
    return blocks.get(start)!;
  }

  /**
   * Lists what a walk from the validations `from`, in their order, meets, as walk() does: each
   * validation once, by its own results. A validation that `blockFor` gives a block for is listed
   * as that block instead, when the walk has listed nothing that the block holds, and the walk does
   * not go into it. Otherwise it lists from that validation what an earlier walk listed from it
   * that had listed the same of what it reaches, which depends on nothing else. With `seen`, the
   * numbers of what such a walk has listed, it lists from one validation for that walk, and adds
   * the numbers of what it lists, which that validation reaches, to `seen`.
   */
  function list(
    from: readonly Validation[],
    blockFor: (one: Validation) => Block | undefined,
    take: (one: Validation | Block) => void,
    seen?: RangeSet,
  ): void {
    const next: Validation[] = [];
    for (let i = from.length - 1; i >= 0; i--) next.push(from[i]!);
    const listed = new Set<Validation>();
    // A walk that lists for an earlier one refers to no block itself: the walks that take what it
    // lists do.
    const again = !seen;
    const taking = again
      ? (item: Validation | Block) => {
          if (isBlock(item)) references.set(item, (references.get(item) ?? 0) + 1);
          take(item);
        }
      : take;
    // The numbers of what the walk has listed of the validations that have blocks, as ranges, once
    // it meets a second one: until then, the first block that it took. A validation without a
    // block is a part of one validation at most, so a block that holds it holds the one before it
    // too, and so on up to one that has a block, whose number the ranges keep: the validation where
    // the walk began reaches the block, so the block does not hold it.
    let first: Validation | undefined;
    while (next.length > 0) {
      const one = next.pop()!;
      if (listed.has(one)) continue;
      const block = blockFor(one);
      if (block) {
        if (!first && !seen) {
          first = one;
          taking(block);
          continue;
        }
        seen ??= new RangeSet(rangesOf(first!));
        const number = numberOf(one);
        if (seen.has(number)) continue;
        const reach = rangesOf(one);
        if (!seen.meets(reach)) {
          seen.add(reach);
          taking(block);
          continue;
        }
        if (again) {
          const key = seen.common(reach);
          let rest = rests.get(one);
          if (!rest) rests.set(one, (rest = new Map()));
          let items = rest.get(key);
          if (!items) {
            const taken: (Validation | Block)[] = [];
            list([one], blockFor, (item) => taken.push(item), seen);
            rest.set(key, (items = taken));
          }
          for (const item of items) taking(item);
          seen.add(reach);
          continue;
        }
        seen.addRange(number, number);
      }
      listed.add(one);
      taking(one);
      for (let i = one.parts.length - 1; i >= 0; i--) next.push(one.parts[i]!);
    }
  }

  // The results of a block, by kind, with their ranks from the block's first result on, in the
  // order of the report, as they are read: a merge of the own results of the validations that it
  // lists and of the blocks that it holds. A block that only one block or walk refers to is taken
  // into it; any other has a merge of its own, made before those of the blocks that hold it.
  const merged = new Map<Block, Record<Kind, List | undefined>>();
  function mergeOf(top: Block): Record<Kind, List | undefined> {
    const next = [top];
    while (next.length > 0) {
      const block = next.at(-1)!;
      if (merged.has(block)) {
        next.pop();
        continue;
      }
      const waiting = next.length;
      const lists = { violations: [] as List[], others: [] as List[] };
      const ownOf = ({ results }: Validation, base: number) => {
        if (results.length === 0) return;
        const sorted = own(results);
        for (const kind of KINDS)
          if (sorted[kind].size > 0) lists[kind].push({ sorted: sorted[kind], base });
      };
      const inner: [Block, number][] = [[block, 0]];
      while (inner.length > 0) {
        const [one, base] = inner.pop()!;
        ownOf(one.validation, base);
        for (const { one: item, offset } of one.items) {
          if (!isBlock(item)) ownOf(item, base + offset);
          else if ((references.get(item) ?? 0) < 2) inner.push([item, base + offset]);
          else {
            const merge = merged.get(item);
            if (!merge) next.push(item);
            else
              for (const kind of KINDS) {
                const list = merge[kind];
                if (list)
                  lists[kind].push({ sorted: list.sorted, base: base + offset + list.base });
              }
          }
        }
      }
      if (next.length > waiting) continue;
      next.pop();
      // A merge of one list is that list.
      const of = (kind: Kind): List | undefined =>
        lists[kind].length < 2 ? lists[kind][0] : { sorted: new Merge(lists[kind]), base: 0 };
      merged.set(block, { violations: of('violations'), others: of('others') });
    }
    return merged.get(top)!;
  }

  return {
    list,
    mergeOf,
    /**
     * The block of a validation that the walk of an earlier root listed, that is a merge, or that
     * one of those reaches: the walks of more than one root can reach it.
     */
    shared:
      (old: ReadonlySet<Validation>) =>
      (one: Validation): Block | undefined =>
        blocks.get(one) ?? (old.has(one) || merge(one) ? blockOf(one) : undefined),
  };
}
