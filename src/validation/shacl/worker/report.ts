import { createHash } from 'node:crypto';

import { percentEncodeRefused } from '../../../domain/lexical/uri';
import type { ShapeValidationError } from '../validation.types';
import { RDF_NAMESPACE, SHACL_NAMESPACE as SH, XSD_NAMESPACE } from '../shacl.constants';
import {
  type EngineContext,
  type EngineResult,
  type EngineShape,
  factory,
  type PathStep,
  type Term,
  toNT,
} from './engine';

// The report of a validation: its results as HD returns them, in a fixed order, within the limits
// of the report (#129, #222), and the names of the nodes of the shapes' lists and paths in it.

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
  for (const nested of detailsInOrder(result)) {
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

// Results in a fixed order (focus node, shape, path, component, then the value, which only orders
// them and is not reported), so that a cut report keeps the same results whichever order the engine
// found them in, in full and in incremental validation. Texts that are the same for LONG characters
// have the order of their hashes. Each list is sorted once in a validation, with the key of each
// result.
function sorted(results: readonly EngineResult[]) {
  return once(results, 'sorted', () => {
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
      .map((r): [string, EngineResult] => [key(r), r])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return { results: keyed.map(([, r]) => r), keys: keyed.map(([k]) => k) };
  });
}

/** Results in the fixed order of a report. */
export const sortedResults = (results: readonly EngineResult[]): readonly EngineResult[] =>
  sorted(results).results;

// The details of a result whose validation gives them in parts (setDetailParts), which other
// results can share, such as the results of the qualified value shapes at one value.
const detailParts = new WeakMap<object, () => readonly (readonly EngineResult[])[]>();

/**
 * Gives the details of `result` as the lists that `parts` makes, in their order, which the report
 * reads in place of its `results`: it sorts each list once, and reads the details only as far as
 * it keeps them.
 */
export function setDetailParts(
  result: EngineResult,
  parts: () => readonly (readonly EngineResult[])[],
): void {
  detailParts.set(result, parts);
}

// The details of a result in the order of sortedResults, as far as they are read: each of its lists
// sorted once, and the lists merged by the keys of their results and, for the same key, in their
// order, as sortedResults orders the lists joined.
function* detailsInOrder(result: EngineResult): Generator<EngineResult> {
  const parts = (detailParts.get(result)?.() ?? [result.results])
    .filter((part) => part.length > 0)
    .map(sorted);
  // A heap of the parts, by the key of the next result of each, then by their order.
  const next = parts.map(() => 0),
    heap = parts.map((_, i) => i);
  const before = (a: number, b: number) => {
    const x = parts[a]!.keys[next[a]!]!,
      y = parts[b]!.keys[next[b]!]!;
    return x < y || (x === y && a < b);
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
    const part = heap[0]!;
    yield parts[part]!.results[next[part]!++]!;
    if (next[part] === parts[part]!.results.length) {
      const last = heap.pop()!;
      if (heap.length === 0) return;
      heap[0] = last;
    }
    down(0);
  }
}

/** The results that fit in the budget, in the order of {@link sortedResults}. */
export function keep(results: readonly EngineResult[], budget: Budget): ShapeValidationError[] {
  const kept: ShapeValidationError[] = [];
  for (const r of sortedResults(results)) {
    const one = serialize(r, budget);
    if (!one) break;
    kept.push(one);
  }
  return kept;
}
