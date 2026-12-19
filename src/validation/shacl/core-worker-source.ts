import {
  SHACL_CORE_PARAMETERS,
  SHACL_EXTENSION_ROOTS,
  SHACL_REFUSED_CLASSES,
} from './shacl-core-parameters';
import { REPORT_CODES, REPORT_MAX_CHARACTERS } from './validation-errors';

/**
 * Plain JS keeps native ESM imports intact in the CommonJS build. No user code is executed. It runs
 * in a child process of HD (ADR 0012): it gets a validation over the IPC channel and sends the
 * answer back. It ends when its channel to HD closes: at once when it is idle, and after its
 * validation when it is busy, which does not end when HD ends abruptly (ADR 0012).
 */
export const coreWorkerSource = String.raw`
process.on('disconnect', () => process.exit(0));
const { createHash } = require('node:crypto');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
let cachedHash, cachedValidator, factory, parseRegex, toNT;
// The IRI of a term as the caller knows it: a node of the shapes' lists and paths is a blank node
// to the engine, labelled by a hash of its IRI (see structuralNodes); refusals, reports and filters
// use the IRI. labels has the IRI of each label in the current validation.
let labels = new Map();
const iriOf = (label) => labels.get(label)?.text ?? label;
const nameOf = (term) => (term.termType === 'BlankNode' ? iriOf(term.value) : term.value);
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const allowed = new Set(${JSON.stringify(SHACL_CORE_PARAMETERS)});
const REPORT_CODES = ${JSON.stringify(REPORT_CODES)};
const MAX_CHARACTERS = ${REPORT_MAX_CHARACTERS};
function fail(message) {
  const error = new Error(message);
  error.code = 'InvalidShapesGraph';
  throw error;
}
// Whether a pattern can backtrack exponentially (ADR 0006). A JavaScript expression backtracks when
// a part that repeats (a quantifier with a maximum above one) holds a quantifier whose count
// varies, as in ^(a+)+$ or ^(a?){25}a{25}$: the repetitions can split a value in exponentially many
// ways. A part that is only optional (?), or a fixed count ({2}), cannot. More than 25 varying
// quantifiers in one pattern, and syntax the parser (ret, as safe-regex2 uses it) cannot read, such
// as lookbehind, which the XPath patterns of SHACL lack too, are refused as well. Overlapping
// alternatives (^(a|a)*$) and polynomial patterns (.*.*=.*) are not caught; the mutation timeout
// bounds them.
function riskyPattern(source) {
  let tree;
  try {
    tree = parseRegex(source);
  } catch {
    return true;
  }
  const types = parseRegex.types;
  let varying = 0;
  const work = [[tree, false]];
  while (work.length) {
    const [node, repeated] = work.pop();
    let inside = repeated;
    if (node.type === types.REPETITION) {
      if (node.min !== node.max) {
        if (repeated) return true;
        varying++;
      }
      if (node.max > 1) inside = true;
    }
    const body = node.type === types.REPETITION ? node.value : node;
    for (const option of body.options || []) for (const child of option) work.push([child, inside]);
    for (const child of body.stack || []) work.push([child, inside]);
  }
  return varying > 25;
}
// Whether a quad types its subject with the class IRI; a literal object of that spelling does not.
const isType = (q, iri) =>
  q.predicate.value === RDF + 'type' && q.object.termType === 'NamedNode' && q.object.value === iri;
// The identity of a term, as termKey in core-incremental.ts gives it: kind and value, and a
// literal's language or else its datatype. A node of the shapes' lists and paths counts by its IRI.
const keyOf = (t) =>
  JSON.stringify(
    t.termType === 'Literal'
      ? ['literal', t.value, t.language ? '@' + t.language : t.datatype.value]
      : ['iri', nameOf(t)],
  );
function checkShapes(dataset) {
  const all = [...dataset];
  const bySubject = new Map();
  for (const q of all) {
    const a = bySubject.get(q.subject.value) || [];
    a.push(q);
    bySubject.set(q.subject.value, a);
  }
  const roots = new Set(
    all
      .filter(
        (q) =>
          (q.predicate.value.startsWith(SH) &&
            (allowed.has(q.predicate.value.slice(SH.length)) ||
              ${JSON.stringify(SHACL_EXTENSION_ROOTS)}.some(
                (name) => q.predicate.value === SH + name,
              ))) ||
          (q.predicate.value === RDF + 'type' &&
            q.object.termType === 'NamedNode' &&
            [SH + 'NodeShape', SH + 'PropertyShape'].includes(q.object.value)),
      )
      .map((q) => q.subject.value),
  );
  const shapeNodes = new Set(),
    shapeQuads = new Set(),
    dependencies = new Map();
  function list(term) {
    const result = [],
      seen = new Set();
    while (term.value !== RDF + 'nil') {
      // A literal that spells the IRI of a list node is not that node.
      if (term.termType === 'Literal') fail('Malformed RDF list at the literal ' + term.value);
      if (seen.has(term.value)) fail('Cyclic RDF list');
      seen.add(term.value);
      const qs = bySubject.get(term.value) || [];
      const first = qs.filter((q) => q.predicate.value === RDF + 'first');
      const rest = qs.filter((q) => q.predicate.value === RDF + 'rest');
      if (first.length !== 1 || rest.length !== 1) fail('Malformed RDF list at ' + nameOf(term));
      qs.forEach((q) => shapeQuads.add(q));
      result.push(first[0].object);
      term = rest[0].object;
    }
    return result;
  }
  // The path forms that shacl-engine evaluates (its parsePath): one step, or a sequence of two or
  // more steps; a step is a predicate, one operator around a predicate (sh:inversePath,
  // sh:zeroOrOnePath, sh:zeroOrMorePath, sh:oneOrMorePath), or sh:alternativePath of predicates.
  // The engine reads any other operand as a predicate and finds no or too few values, so a
  // constraint on such a path would not be checked: an operator around another operator, a sequence
  // inside a step, an alternative with a member that is not a predicate. Those are refused (ADR
  // 0006, #116). within: undefined for the path itself, 'step' for a member of a sequence,
  // 'operand' where only a predicate is evaluated.
  function path(term, within, seen = new Set()) {
    // An IRI is a predicate path; only a path node of the shapes (see structuralNodes) is a blank
    // node.
    if (term.termType === 'Literal') fail('Invalid SHACL path: the literal ' + term.value);
    if (term.termType === 'NamedNode') {
      // The engine reads rdf:nil as an empty sequence, whose value is the focus node itself.
      if (within === undefined && term.value === RDF + 'nil')
        fail('Unsupported SHACL path: rdf:nil, which the engine reads as an empty sequence');
      return;
    }
    const qs = bySubject.get(term.value) || [];
    const definitions = qs.filter((q) =>
      [
        SH + 'inversePath',
        SH + 'alternativePath',
        SH + 'zeroOrMorePath',
        SH + 'oneOrMorePath',
        SH + 'zeroOrOnePath',
        RDF + 'first',
      ].includes(q.predicate.value),
    );
    if (!definitions.length) fail('Invalid SHACL path');
    if (seen.has(term.value)) fail('Cyclic SHACL path');
    const next = new Set([...seen, term.value]);
    if (definitions.length !== 1) fail('Ambiguous SHACL path');
    if (within === 'operand')
      fail(
        'Unsupported SHACL path: a path operator or sequence where the engine evaluates only a predicate',
      );
    qs.forEach((q) => shapeQuads.add(q));
    const def = definitions[0];
    if (def.predicate.value === RDF + 'first') {
      if (within === 'step') fail('Unsupported SHACL path: a sequence inside a sequence');
      const members = list(term);
      if (members.length < 2) fail('SHACL sequence/alternative path requires at least two members');
      members.forEach((member) => path(member, 'step', next));
    } else if (def.predicate.value === SH + 'alternativePath') {
      const members = list(def.object);
      if (members.length < 2) fail('SHACL sequence/alternative path requires at least two members');
      members.forEach((member) => path(member, 'operand', next));
    } else path(def.object, 'operand', next);
  }
  function visit(id, stack = new Set()) {
    if (stack.has(id)) fail('Recursive shape dependency at ' + iriOf(id));
    if (shapeNodes.has(id)) return;
    shapeNodes.add(id);
    const next = new Set([...stack, id]);
    const qs = bySubject.get(id) || [];
    const refs = [];
    for (const q of qs) {
      shapeQuads.add(q);
      if (!q.predicate.value.startsWith(SH)) continue;
      const name = q.predicate.value.slice(SH.length);
      if (!allowed.has(name)) fail('Unsupported SHACL construct ' + q.predicate.value);
      if (
        [
          'class',
          'datatype',
          'nodeKind',
          'targetClass',
          'targetSubjectsOf',
          'targetObjectsOf',
        ].includes(name) &&
        q.object.termType !== 'NamedNode'
      )
        fail('SHACL ' + name + ' requires an IRI');
      if (
        name === 'nodeKind' &&
        ![
          'IRI',
          'Literal',
          'BlankNode',
          'BlankNodeOrIRI',
          'BlankNodeOrLiteral',
          'IRIOrLiteral',
        ].some((kind) => q.object.value === SH + kind)
      )
        fail('Unknown SHACL node kind');
      if (
        ['pattern', 'flags'].includes(name) &&
        q.object.datatype?.value !== 'http://www.w3.org/2001/XMLSchema#string'
      )
        fail('SHACL ' + name + ' requires a string');
      // The flags that SHACL defines and JavaScript shares. The engine compiles a pattern once per
      // shape and reuses it, so a stateful flag (g, y) would make the verdict depend on the order
      // of the values.
      if (name === 'flags' && !/^[ims]*$/.test(q.object.value))
        fail('SHACL flags support only i, m and s');
      if (
        [
          'minCount',
          'maxCount',
          'minLength',
          'maxLength',
          'qualifiedMinCount',
          'qualifiedMaxCount',
        ].includes(name) &&
        (!/^\d+$/.test(q.object.value) ||
          q.object.datatype?.value !== 'http://www.w3.org/2001/XMLSchema#integer')
      )
        fail('Invalid SHACL count ' + name);
      if (
        ['deactivated', 'closed', 'uniqueLang', 'qualifiedValueShapesDisjoint'].includes(name) &&
        (q.object.datatype?.value !== 'http://www.w3.org/2001/XMLSchema#boolean' ||
          !['true', 'false', '1', '0'].includes(q.object.value))
      )
        fail('Invalid SHACL boolean ' + name);
      // Until shacl-engine's result cache stops replaying a nested failure as conforming, a
      // disjoint count can leave out a value it should count, so the construct is refused rather
      // than trusted.
      if (name === 'qualifiedValueShapesDisjoint' && ['true', '1'].includes(q.object.value))
        fail(
          'Unsupported SHACL construct sh:qualifiedValueShapesDisjoint true: the engine can miscount disjoint qualified values',
        );
      if (name === 'path') path(q.object);
      if (
        ['equals', 'disjoint', 'lessThan', 'lessThanOrEquals', 'severity'].includes(name) &&
        q.object.termType !== 'NamedNode'
      )
        fail('SHACL ' + name + ' requires an IRI');
      if (['and', 'or', 'xone', 'in', 'languageIn', 'ignoredProperties'].includes(name)) {
        const members = list(q.object);
        if (
          name === 'languageIn' &&
          members.some((t) => t.datatype?.value !== 'http://www.w3.org/2001/XMLSchema#string')
        )
          fail('languageIn requires string list members');
        // HD stores language tags in lower case, and the engine compares them by case: an
        // upper-case member could never match. Nor could the wildcard, which the engine compares as
        // a prefix.
        if (name === 'languageIn' && members.some((t) => t.value !== t.value.toLowerCase()))
          fail('languageIn requires lower-case language tags');
        if (name === 'languageIn' && members.some((t) => t.value === '*'))
          fail('languageIn does not support the wildcard *');
        if (name === 'ignoredProperties' && members.some((t) => t.termType !== 'NamedNode'))
          fail('ignoredProperties requires IRI list members');
        if (['and', 'or', 'xone'].includes(name) && members.some((t) => t.termType === 'Literal'))
          fail('Logical shape list members must be resources');
        if (['and', 'or', 'xone'].includes(name)) refs.push(...members.map((t) => t.value));
      }
      if (['property', 'node', 'not', 'qualifiedValueShape'].includes(name)) {
        if (q.object.termType === 'Literal') fail('Shape references must be resources');
        if (
          name === 'property' &&
          (bySubject.get(q.object.value) || []).filter((t) => t.predicate.value === SH + 'path')
            .length !== 1
        )
          fail('Property shape requires exactly one path');
        refs.push(q.object.value);
      }
    }
    const paths = qs.filter((q) => q.predicate.value === SH + 'path');
    if (paths.length > 1) fail('Property shape has multiple paths');
    for (const predicate of new Set(
      qs.filter((q) => q.predicate.value.startsWith(SH)).map((q) => q.predicate.value),
    )) {
      if (
        [
          'path',
          'datatype',
          'nodeKind',
          'minCount',
          'maxCount',
          'minExclusive',
          'minInclusive',
          'maxExclusive',
          'maxInclusive',
          'minLength',
          'maxLength',
          'pattern',
          'flags',
          'uniqueLang',
          'qualifiedValueShape',
          'qualifiedMinCount',
          'qualifiedMaxCount',
          'qualifiedValueShapesDisjoint',
          'closed',
          'ignoredProperties',
          'deactivated',
          'severity',
        ].some((name) => predicate === SH + name) &&
        qs.filter((q) => q.predicate.value === predicate).length > 1
      )
        fail('Multiple SHACL parameter values for ' + predicate);
    }
    // A type is an IRI: a literal that spells a SHACL class is data, as everywhere in this check.
    if (qs.some((q) => isType(q, SH + 'PropertyShape')) && paths.length !== 1)
      fail('Property shape requires exactly one path');
    if (qs.some((q) => isType(q, SH + 'NodeShape')) && paths.length)
      fail('Node shape cannot have a path');
    if (
      !paths.length &&
      qs.some((q) =>
        [
          'minCount',
          'maxCount',
          'uniqueLang',
          'lessThan',
          'lessThanOrEquals',
          'qualifiedValueShape',
          'qualifiedMinCount',
          'qualifiedMaxCount',
        ].some((name) => q.predicate.value === SH + name),
      )
    )
      fail('Property-only constraint on a node shape');
    if (
      qs.some((q) =>
        [SH + 'qualifiedMinCount', SH + 'qualifiedMaxCount'].includes(q.predicate.value),
      ) &&
      !qs.some((q) => q.predicate.value === SH + 'qualifiedValueShape')
    )
      fail('Qualified count requires qualifiedValueShape');
    for (const pattern of qs.filter((q) => q.predicate.value === SH + 'pattern')) {
      const flags = qs.find((q) => q.predicate.value === SH + 'flags')?.object.value || '';
      try {
        new RegExp(pattern.object.value, flags);
      } catch {
        fail('Invalid SHACL pattern or flags');
      }
      // Such a pattern could hold the validation lock for the whole mutation timeout.
      if (riskyPattern(pattern.object.value))
        fail(
          'SHACL pattern refused: a repeated part with a varying quantifier, more than 25 varying quantifiers, or syntax outside the supported dialect',
        );
    }
    dependencies.set(id, refs);
    refs.forEach((ref) => visit(ref, next));
  }
  roots.forEach((root) => visit(root));
  // Reject extension declarations even if they have no conventional target.
  for (const q of all)
    if (
      (shapeNodes.has(q.subject.value) &&
        q.predicate.value.startsWith(SH) &&
        !allowed.has(q.predicate.value.slice(SH.length))) ||
      q.predicate.value === 'http://www.w3.org/2002/07/owl#imports' ||
      ${JSON.stringify(SHACL_REFUSED_CLASSES)}.some((name) => isType(q, SH + name))
    )
      fail('Unsupported SHACL/import construct ' + q.predicate.value);
  // sh:class includes rdfs:subClassOf semantics; preserve ontology triples for compilation.
  all
    .filter((q) => q.predicate.value === 'http://www.w3.org/2000/01/rdf-schema#subClassOf')
    .forEach((q) => shapeQuads.add(q));
  return { quads: [...shapeQuads], roots: [...roots] };
}
// A property path in SPARQL's property path syntax, with full IRIs: ^<p> for sh:inversePath, <p>*,
// <p>+ and <p>? for the repeated paths, (<p>|<q>) for sh:alternativePath, a sequence joined by /. A
// path of one predicate stays the bare IRI. The engine has a step per member of a sequence
// (parsePath).
function pathText(steps) {
  if (!steps?.length) return undefined;
  if (
    steps.length === 1 &&
    steps[0].predicates.length === 1 &&
    steps[0].quantifier === 'one' &&
    steps[0].start === 'subject'
  )
    return steps[0].predicates[0].value;
  const quantifiers = { one: '', zeroOrMore: '*', oneOrMore: '+', zeroOrOne: '?' };
  return steps
    .map((step) => {
      const predicates = step.predicates.map((p) => '<' + p.value + '>');
      const operand = predicates.length > 1 ? '(' + predicates.join('|') + ')' : predicates[0];
      return (step.start === 'object' ? '^' : '') + operand + quantifiers[step.quantifier];
    })
    .join('/');
}
// A term as the engine tells terms apart: by kind, value, language and datatype.
function termKey(term) {
  return [term.termType, term.value, term.language || '', term.datatype?.value || ''].join(' ');
}
// What is worked out for a term, path, list or shape of the current validation, once for each and
// not for each result that names it, and for a value that is a text, such as a pattern. An IRI,
// value or message can have millions of characters, and a result that does not fit in the report is
// tried again for each result above it (#222).
let facts = new WeakMap(),
  texts = new Map();
function once(object, name, make) {
  if (object === null || typeof object !== 'object') {
    if (!texts.has(name)) texts.set(name, new Map());
    const known = texts.get(name);
    if (!known.has(object)) known.set(object, make(object));
    return known.get(object);
  }
  let known = facts.get(object);
  if (!known) facts.set(object, (known = {}));
  return (known[name] ??= make(object));
}
// A text in a sort key or an identity: a long one by its start and a hash. Only a long one is kept,
// as there can be as many terms as the data has, and as a new text: a slice would keep the whole
// one.
const LONG = 300;
const brief = (text) => (text.length > LONG ? [text.slice(0, LONG), sha256(text)].join('') : text);
const briefOf = (term, name, text) =>
  nameOf(term).length + (term.language?.length || 0) + (term.datatype?.value.length || 0) > LONG
    ? once(term, name, () => brief(text(term)))
    : text(term);
const idOf = (term) => briefOf(term, 'id', toNT);
// The engine knows each pair of a shape and a focus node, and each result, by a text with their
// terms and the quads of the value's paths. With a long IRI, those of a thousand results are more
// than the heap holds.
function contextId({ shape = this.shape } = {}) {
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
const field = (text) => ({
  text,
  size: text.length > MAX_CHARACTERS ? Infinity : JSON.stringify(text).length - 2,
});
const total = (parts) => parts.reduce((sum, part) => sum + part.size, 0);
const textOf = (parts) => parts.map((part) => part.text).join('');
const nameField = (term) => once(term, 'name', () => field(nameOf(term)));
// A text as the report has it, in parts: an IRI in place of each label of a node of the shapes'
// lists and paths. _:<label>, as the engine writes a term, becomes <IRI>, and a bare label, as a
// member of a list, the IRI alone. A label can follow any character, a hexadecimal one included, so
// a label can end at each position with 64 of them before it.
function named(text) {
  if (!labels.size || text.length > MAX_CHARACTERS) return [field(text)];
  const parts = [];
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
const valueParts = (value) =>
  value?.termType
    ? once(value, 'value', () =>
        value.value.length > MAX_CHARACTERS ? [field(value.value)] : named(toNT(value)),
      )
    : Array.isArray(value)
      ? once(value, 'value', () =>
          value.flatMap((term, i) => [...(i ? [field(', ')] : []), ...named(term.value)]),
        )
      : named(String(value));
const valueSize = (value) => once(value, 'size', () => total(valueParts(value)));
// The messages of a constraint before its values go in: those of its shape, else its own, else
// those of its component, as the engine chooses them. The engine gives its own with a shape that
// has none, and as they are without arguments.
function templatesOf(result) {
  const { shape, args } = result,
    values = { ...args };
  if (shape.message.length) return shape.message;
  for (const name of Object.keys(args)) delete args[name];
  result.shape = { message: [], ptr: { node: () => ({ out: () => ({ terms: [] }) }) } };
  const own = result.message;
  result.shape = shape;
  Object.assign(args, values);
  return own.length
    ? own
    : shape.ptr.node([result.constraintComponent]).out([factory.namedNode(SH + 'message')]).terms;
}
// A message in parts, with the number of a value where one goes: at the first {$name} and the first
// {?name} of each, as the engine does. The engine's own way with them is not used: it takes $$ or
// {?name} in a value as instructions (#220), and makes and keeps a text for each result.
function messageParts(text, names) {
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
  const parts = [];
  let from = 0;
  for (const { at, length, i } of places) {
    parts.push(...named(text.slice(from, at)), i);
    from = at + length;
  }
  return [...parts, ...named(text.slice(from))];
}
// A message, with the length of its text and the number of places of each value.
function messageOf(text, names) {
  const parts = messageParts(text, names),
    places = names.map(() => 0);
  let size = 0;
  for (const part of parts) typeof part === 'number' ? places[part]++ : (size += part.size);
  return { parts, size, places };
}
// The message of a result: all messages of its constraint, joined. They are the same for each
// constraint of a shape and component, but for the values: so the length of a message is that of
// its text, and for each value its length times its places. A value can differ for each result.
function messageField(result, fallback) {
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
      messages.reduce((sum, message) => sum + message.places[i], 0),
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
  const partsOf = (parts) =>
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
// budget.left is the number of results, nested details included, that the report may still hold,
// and budget.characters the length of their JSON: a shape's sh:message or an IRI can be long. A
// result that does not fit is left out (undefined), and the report is marked truncated.
function serialize(result, budget) {
  const component = result.constraintComponent.value;
  const name = component.slice(SH.length).replace('ConstraintComponent', '');
  const parameter = (key, text = nameOf) => {
    const { term } = result.shape.ptr.out([factory.namedNode(SH + key)]);
    return term && once(term, key, () => field(text(term)));
  };
  const datatype = (term) =>
    term.value.replace('http://www.w3.org/2001/XMLSchema#', 'xsd:').replace(RDF, 'rdf:');
  const shape = nameField(result.shape.ptr.term),
    focusNode = nameField(result.focusNode.term),
    value = result.value?.term;
  const fields = {
    code: field(REPORT_CODES[name] || name + 'Violation'),
    shapeId: shape,
    sourceShape: shape,
    subject: focusNode,
    focusNode,
    constraintComponent: field(component),
    severity: nameField(result.severity),
  };
  if (result.path?.length)
    fields.path = once(result.path, 'path', () => field(pathText(result.path)));
  if (['MinCount', 'MaxCount'].includes(name)) {
    const count = new Set(
      result.focusNode.executeAll(result.path).terms.map((term) => briefOf(term, 'key', termKey)),
    ).size;
    fields.actualCount = { text: count, size: String(count).length - 2 };
  }
  if (name === 'Class') fields.expectedClass = parameter('class');
  if (name === 'Datatype') {
    fields.expectedDatatype = parameter('datatype', datatype);
    fields.actualDatatype =
      value?.datatype && once(value.datatype, 'datatype', () => field(datatype(value.datatype)));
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
  const own = Object.entries(fields).filter(([, text]) => text);
  // {"key":"text",…,"details":[]} and the comma before the result in its list: six characters
  // around each field, and 15 more.
  const size = own.reduce((sum, [key, text]) => sum + key.length + text.size + 6, 15);
  if (budget.left <= 0 || size > budget.characters) {
    budget.truncated = true;
    return undefined;
  }
  budget.left--;
  budget.characters -= size;
  const details = [];
  for (const nested of sortedResults(result.results)) {
    const kept = serialize(nested, budget);
    if (!kept) break;
    details.push(kept);
  }
  return { ...Object.fromEntries(own.map(([key, { text }]) => [key, text])), details };
}
// Results in a fixed order (focus node, shape, path, component, then the value, which only orders
// them and is not reported), so that a cut report keeps the same results whichever order the engine
// found them in, in full and in incremental validation. Texts that are the same for LONG characters
// have the order of their hashes.
function sortedResults(results) {
  const path = (steps) => (steps?.length ? once(steps, 'order', () => brief(pathText(steps))) : '');
  const key = (r) =>
    [
      briefOf(r.focusNode.term, 'order', nameOf),
      briefOf(r.shape.ptr.term, 'order', nameOf),
      path(r.path),
      r.constraintComponent.value,
      r.value ? briefOf(r.value.term, 'key', termKey) : '',
    ].join(' ');
  return results
    .map((r) => [key(r), r])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([, r]) => r);
}
// OneDB has no blank nodes, so the RDF lists and paths of the shapes are stored under IRIs. These
// are the nodes the worker turns back into blank nodes: the nodes of the lists that sh:in, sh:and,
// sh:or, sh:xone, sh:languageIn and sh:ignoredProperties name, and the path nodes that sh:path
// reaches (sequence and alternative lists, inverse and repeated paths). An RDF list in the data
// stays an IRI, and so does an IRI with list triples that no shape names: a triple outside the
// shapes cannot change what they mean. Such a node may not occur as a predicate, where a blank node
// cannot stand.
const LIST_PARAMETERS = ['in', 'and', 'or', 'xone', 'languageIn', 'ignoredProperties'].map(
  (name) => SH + name,
);
const PATH_OPERATORS = [
  'inversePath',
  'alternativePath',
  'zeroOrMorePath',
  'oneOrMorePath',
  'zeroOrOnePath',
].map((name) => SH + name);
function shapeStructure(triples, refusePredicates = true) {
  const bySubject = new Map();
  // Only an IRI is a node of a list or path: a triple with the literal subject "L" is not about the
  // IRI L.
  for (const t of triples) {
    if (t.subject.type !== 'iri') continue;
    const a = bySubject.get(t.subject.value) || [];
    a.push(t);
    bySubject.set(t.subject.value, a);
  }
  const structural = new Set();
  const one = (node, predicate) =>
    (bySubject.get(node) || []).find((t) => t.predicate.value === predicate)?.object;
  function list(head, member) {
    for (
      let node = head;
      node.type === 'iri' && node.value !== RDF + 'nil' && !structural.has(node.value);
      node = one(node.value, RDF + 'rest') || { type: 'literal' }
    ) {
      structural.add(node.value);
      const first = one(node.value, RDF + 'first');
      if (first && member) member(first);
    }
  }
  function path(node) {
    if (node.type !== 'iri' || structural.has(node.value)) return;
    const qs = bySubject.get(node.value) || [];
    if (qs.some((t) => t.predicate.value === RDF + 'first')) return list(node, path);
    const operator = qs.find((t) => PATH_OPERATORS.includes(t.predicate.value));
    if (!operator) return;
    structural.add(node.value);
    if (operator.predicate.value === SH + 'alternativePath') list(operator.object, path);
    else path(operator.object);
  }
  // Paths first: a list that a path and a list parameter both name must have its members walked,
  // whatever the order of the triples.
  for (const t of triples) if (t.predicate.value === SH + 'path') path(t.object);
  for (const t of triples) if (LIST_PARAMETERS.includes(t.predicate.value)) list(t.object);
  const predicate = refusePredicates && triples.find((t) => structural.has(t.predicate.value));
  if (predicate)
    fail(
      'A node of an RDF list or path of the shapes is used as a predicate: ' +
        predicate.predicate.value,
    );
  return structural;
}
// sh:in and sh:languageIn in place of the engine's, with the same verdicts. The engine joins the
// members into one text for each result, for the message; here a result has the list itself, and
// messageField makes the text when it fits. A language matches as a prefix (ADR 0006).
const members = (shape, name) =>
  [...shape.ptr.out([factory.namedNode(SH + name)]).list()].map((item) => item.term);
const listConstraint = (component, message, test, args) => ({
  generic: (context) =>
    context.test(test(context.valueOrNode.term), factory.namedNode(SH + component), {
      args,
      message: [factory.literal(message)],
      value: context.valueOrNode,
    }),
});
function compileIn(shape) {
  const terms = new Map(members(shape, 'in').map((term) => [toNT(term), term]));
  return listConstraint(
    'InConstraintComponent',
    'Value is not in {$in}',
    (term) => terms.has(toNT(term)),
    { in: [...terms.values()] },
  );
}
function compileLanguageIn(shape) {
  const tags = new Map(members(shape, 'languageIn').map((term) => [term.value, term]));
  return listConstraint(
    'LanguageInConstraintComponent',
    'Language does not match any of {$languageIn}',
    ({ language }) => Boolean(language) && [...tags.keys()].some((tag) => language.startsWith(tag)),
    { languageIn: [...tags.values()] },
  );
}
// sh:pattern in place of the engine's, which tests the value of every term. The value of a blank
// node, a node of the shapes' lists and paths, is its label, a hash of its IRI that no report
// shows; in SHACL a blank node violates every pattern, as it does every sh:minLength and
// sh:maxLength (#221, ADR 0006).
function compilePattern(shape) {
  const parameter = (name) => shape.ptr.out([factory.namedNode(SH + name)]).value;
  const pattern = parameter('pattern'),
    flags = parameter('flags'),
    regex = new RegExp(pattern, flags);
  const component = factory.namedNode(SH + 'PatternConstraintComponent');
  return {
    generic: (context) => {
      const { termType, value } = context.valueOrNode.term;
      context.test(termType !== 'BlankNode' && regex.test(value), component, {
        args: { flags, pattern },
        message: [factory.literal('Value does not match pattern "{$pattern}"')],
        value: context.valueOrNode,
      });
    },
  };
}
// The triples that make a node part of the shapes' structure, and those that extend the structure
// from it.
const STRUCTURE_PREDICATES = [
  SH + 'path',
  ...LIST_PARAMETERS,
  RDF + 'first',
  RDF + 'rest',
  ...PATH_OPERATORS,
];
const NODE_STRUCTURE_PREDICATES = [RDF + 'first', RDF + 'rest', ...PATH_OPERATORS];
// A triple by its three complete terms: a literal subject "L" is not the IRI L.
const termOf = (t) => [t.type, t.value, t.datatype, t.language];
const tripleKey = (t) => JSON.stringify([termOf(t.subject), termOf(t.predicate), termOf(t.object)]);
// A write must not make a node part of the shapes' lists or paths while that node carries list or
// path triples that the write did not send itself (#163): a client without shapes:write could have
// planted them before any shape named the node. The structure before the write is that of the
// validated triples without those the write created, and with the deleted ones; a stored triple
// that the write sent again was there before. A triple counts as sent when the write inserted a
// triple with its content, so sending planted triples with the shape makes them part of it.
function refuseTakeover(triples, after, change) {
  const inserted = new Set(change.inserted),
    created = new Set(change.created);
  const sentTriples = triples.filter((t) => inserted.has(t.id));
  if (
    !change.deleted.length &&
    !sentTriples.some((t) => STRUCTURE_PREDICATES.includes(t.predicate.value))
  )
    return;
  const sent = new Set(sentTriples.map(tripleKey));
  const before = shapeStructure(
    [
      ...triples.filter(
        (t) => STRUCTURE_PREDICATES.includes(t.predicate.value) && !created.has(t.id),
      ),
      ...change.deleted,
    ],
    false,
  );
  const taken = triples.find(
    (t) =>
      t.subject.type === 'iri' &&
      after.has(t.subject.value) &&
      !before.has(t.subject.value) &&
      NODE_STRUCTURE_PREDICATES.includes(t.predicate.value) &&
      !sent.has(tripleKey(t)),
  );
  if (taken)
    fail(
      'The shapes would take over RDF list or path triples that this write did not send, stored on ' +
        taken.subject.value +
        ': delete them, or, if they belong to the shape, send them with it in one write',
    );
}
const validate = async ({
  triples,
  explicitShapes,
  subject,
  inspect,
  focus,
  change,
  maxResults,
}) => {
  try {
    if (!factory) {
      const [model, datasets, regex, ntriples] = await Promise.all([
        import('@rdfjs/data-model'),
        import('@rdfjs/dataset'),
        import('ret'),
        import('@rdfjs/to-ntriples'),
      ]);
      factory = Object.create(model.default);
      factory.dataset = datasets.default.dataset.bind(datasets.default);
      parseRegex = regex.default;
      toNT = ntriples.default;
      const { default: Context } = await import('shacl-engine/lib/Context.js');
      Context.prototype.id = contextId;
    }
    const structuralNodes = shapeStructure([...triples, ...(explicitShapes || [])]);
    if (change) refuseTakeover(triples, structuralNodes, change);
    labels = new Map([...structuralNodes].map((iri) => [sha256(iri), field(iri)]));
    function term(t) {
      return t.type === 'iri'
        ? structuralNodes.has(t.value)
          ? factory.blankNode(sha256(t.value))
          : factory.namedNode(t.value)
        : t.language
          ? factory.literal(t.value, t.language)
          : factory.literal(
              t.value,
              factory.namedNode(t.datatype || 'http://www.w3.org/2001/XMLSchema#string'),
            );
    }
    const data = factory.dataset(
      triples.map((t) => factory.quad(term(t.subject), term(t.predicate), term(t.object))),
    );
    const source = explicitShapes
      ? factory.dataset(
          explicitShapes.map((t) =>
            factory.quad(term(t.subject), term(t.predicate), term(t.object)),
          ),
        )
      : data;
    const shapes = checkShapes(source);
    // A hash per triple first: the shapes as one text can be too long for the process.
    const hash = sha256(
      shapes.quads
        .map((q) =>
          sha256(
            JSON.stringify([
              q.subject.termType,
              q.subject.value,
              q.predicate.termType,
              q.predicate.value,
              q.object.value,
              q.object.datatype?.value,
              q.object.language,
            ]),
          ),
        )
        .sort()
        .join(),
    );
    if (hash !== cachedHash) {
      const { Validator } = await import('shacl-engine');
      cachedValidator = new Validator(factory.dataset(shapes.quads), {
        factory,
        details: true,
        validations: [
          [factory.namedNode(SH + 'pattern'), compilePattern],
          [factory.namedNode(SH + 'in'), compileIn],
          [factory.namedNode(SH + 'languageIn'), compileLanguageIn],
        ],
      });
      cachedHash = hash;
    }
    const { PathList } = await import('grapoi');
    const targetContext = { focusNode: new PathList({ dataset: data, factory }) };
    // With focus nodes (incremental validation), the data is a subgraph around them. Each shape
    // validates only its targets among them, with everything that follows from them, such as the
    // results of nested shapes, which name a value node as focus node. A focus node is a term: a
    // literal target is validated when that literal is a focus node, not an IRI of its spelling.
    const focusSet = focus ? new Set(focus.map((t) => keyOf(term(t)))) : undefined;
    const counts = (t) =>
      (!subject || nameOf(t) === subject) && (!focusSet || focusSet.has(keyOf(t)));
    const appliedShapeIds = [];
    const reportResults = [];
    for (const shape of [...cachedValidator.shapes.values()]) {
      const targets = (await shape.resolveTargets(targetContext)).terms.filter(counts);
      if (shape.deactivated || targets.length === 0) continue;
      appliedShapeIds.push(nameOf(shape.ptr.term));
      if (focusSet)
        reportResults.push(
          ...(await cachedValidator.validate({ dataset: data, terms: targets }, [shape.ptr]))
            .results,
        );
    }
    if (!focusSet)
      reportResults.push(...(await cachedValidator.validate({ dataset: data })).results);
    // For one subject (the resolved route), the report and its verdicts are those of that
    // subject.
    const relevant = subject
      ? reportResults.filter((r) => nameOf(r.focusNode.term) === subject)
      : reportResults;
    const violations = relevant.filter((r) => r.severity.value === SH + 'Violation');
    // Violations first: the report keeps what blocks a write when it has to leave results out.
    const budget = { left: maxResults, characters: MAX_CHARACTERS, truncated: false };
    const keep = (list) => {
      const kept = [];
      for (const r of sortedResults(list)) {
        const one = serialize(r, budget);
        if (!one) break;
        kept.push(one);
      }
      return kept;
    };
    const errors = keep(violations);
    const warnings = keep(relevant.filter((r) => r.severity.value !== SH + 'Violation'));
    const shapeSubjects = new Set(shapes.quads.map((q) => q.subject.value));
    process.send({
      result: {
        valid: violations.length === 0,
        conforms: relevant.length === 0,
        errors,
        warnings,
        appliedShapeIds,
        ...(budget.truncated ? { truncated: true } : {}),
        ...(inspect
          ? { shapeTriples: triples.filter((t) => shapeSubjects.has(term(t.subject).value)) }
          : {}),
      },
    });
  } catch (error) {
    // Only the worker's own refusal passes its code; anything else, a Node error code included,
    // is an engine failure.
    process.send({
      error: {
        code:
          error.code === 'InvalidShapesGraph' ? 'InvalidShapesGraph' : 'ValidationEngineFailure',
        message: error.message,
      },
    });
  } finally {
    // The shapes stay for the next validation, and what is known of them refers to the data of
    // this one.
    facts = new WeakMap();
    texts = new Map();
  }
};
// One message per turn of the event loop, as a worker thread's port delivered them: an error that
// ends the process ends it before the next message is read.
process.on('message', (message) => setImmediate(() => validate(message)));
`;
