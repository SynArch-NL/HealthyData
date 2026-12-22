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
  };
}
// The own results of a report, sorted once.
const sorted = (results: readonly EngineResult[]): Sorted =>
  once(results, 'sorted', () => sortedOf(results));

/**
 * The results of the lists of `listing`, in the order of the report, as far as they are read: by
 * their keys and, for the same key, by their ranks. A merge of the lists, each sorted.
 */
export function* inOrder(listing: Listing): Generator<EngineResult> {
  const lists = listing.filter((list) => list.sorted.results.length > 0);
  const next = lists.map(() => 0),
    heap = lists.map((_, i) => i);
  const before = (a: number, b: number) => {
    const x = lists[a]!,
      y = lists[b]!;
    const i = next[a]!,
      j = next[b]!;
    const p = x.sorted.keys[i]!,
      q = y.sorted.keys[j]!;
    return p < q || (p === q && x.base + x.sorted.at[i]! < y.base + y.sorted.at[j]!);
  };
  const down = (from: number) => {
    for (let i = from; ; ) {
      let first = i;
      for (const child of [2 * i + 1, 2 * i + 2])
        if (child < heap.length && before(heap[child]!, heap[first]!)) first = child;
      if (first === i) return;
      [heap[i], heap[first]] = [heap[first]!, heap[i]!];
      i = first;
    }
  };
  for (let i = (heap.length >> 1) - 1; i >= 0; i--) down(i);
  while (heap.length > 0) {
    const list = heap[0]!;
    yield lists[list]!.sorted.results[next[list]!++]!;
    if (next[list] === lists[list]!.sorted.results.length) {
      const last = heap.pop()!;
      if (heap.length === 0) return;
      heap[0] = last;
    }
    down(0);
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

// The details of a result, as lists in the order of the report: of each validation that setDetails
// gave it, the own results of each validation that it reaches, or else the result's own details.
function detailsOf(result: EngineResult): Listing {
  const validations = detailsFrom.get(result);
  if (!validations) return [{ sorted: sorted(result.results), base: 0 }];
  const lists: List[] = [];
  let base = 0;
  for (const validation of validations)
    for (const one of once(validation, 'reached', () => {
      const reached: Validation[] = [];
      walk(validation, (each) => reached.push(each));
      return reached;
    })) {
      lists.push({ sorted: sorted(one.results), base });
      base += one.results.length;
    }
  return lists;
}

/**
 * The results of the runs of the validator whose reports are `reports`, of the focus node `subject`
 * or of all: their violations, and the others, in the order of the report. The reports' own
 * results, and for each validation of a root shape at a target the distinct results that it
 * reaches, one after another, as the runs gave them: a validation that more than one of those
 * reaches gives its results for each.
 */
export function reported(
  reports: readonly EngineReport[],
  subject: string | undefined,
): { readonly violations: Listing; readonly others: Listing } {
  const relevant = (r: EngineResult) => !subject || nameOf(r.focusNode.term) === subject;
  const isViolation = (r: EngineResult) => r.severity.value === SH + 'Violation';
  // The results of each validation the first time that the runs reach it, by their ranks; for a
  // validation that they reach again, a list of its results with the ranks of that place.
  const first = { violations: [] as EngineResult[], others: [] as EngineResult[] };
  const ranks = { violations: [] as number[], others: [] as number[] };
  const again = { violations: [] as List[], others: [] as List[] };
  const met = new Set<readonly EngineResult[]>();
  let rank = 0;
  const add = (results: readonly EngineResult[]) => {
    if (results.length === 0) return;
    if (!met.has(results)) {
      met.add(results);
      for (const r of results) {
        if (!relevant(r)) continue;
        const kind = isViolation(r) ? 'violations' : 'others';
        first[kind].push(r);
        ranks[kind].push(rank++);
      }
      return;
    }
    const split = once(results, 'again', () => {
      const all = results.filter(relevant);
      const kind = (violations: boolean) => {
        const places: number[] = [];
        all.forEach((r, i) => isViolation(r) === violations && places.push(i));
        return sortedOf(
          places.map((i) => all[i]!),
          places,
        );
      };
      return { violations: kind(true), others: kind(false), size: all.length };
    });
    for (const kind of ['violations', 'others'] as const)
      if (split[kind].results.length > 0) again[kind].push({ sorted: split[kind], base: rank });
    rank += split.size;
  };
  for (const report of reports) {
    add(report.results);
    for (const validation of sharedWith.get(report)?.parts ?? NONE)
      walk(validation, (one) => add(one.results));
  }
  const listing = (kind: 'violations' | 'others'): Listing =>
    first[kind].length + again[kind].length === 0
      ? []
      : [{ sorted: sortedOf(first[kind], ranks[kind]), base: 0 }, ...again[kind]];
  return { violations: listing('violations'), others: listing('others') };
}
