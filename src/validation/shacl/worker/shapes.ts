import ret, { types, type Tokens } from 'ret';

import type { CoreTerm, CoreTriple } from '../core-dataset';
import { type ListGraph, listDefect, listMembers, walkList } from '../rdf-list';
import {
  LIST_PARAMETERS,
  LOGICAL_PARAMETERS,
  PATH_OPERATORS,
  SHACL_CORE_PARAMETERS,
  SHACL_EXTENSION_ROOTS,
  SHACL_REFUSED_CLASSES,
  SHAPE_REFERENCES,
  type ShaclCoreParameter,
  STRUCTURE_PREDICATES,
} from '../shacl-constructs';
import {
  OWL_IMPORTS,
  RDF_FIRST,
  RDF_NIL,
  RDF_REST,
  RDF_TYPE,
  RDFS_SUBCLASS_OF,
  SH_NODE_SHAPE_URI,
  SH_PROPERTY_SHAPE_URI,
  SHACL_NAMESPACE as SH,
  XSD_BOOLEAN,
  XSD_INTEGER,
  XSD_STRING,
} from '../shacl.constants';
import type { Dataset, Quad, Term } from './engine';
import type { StructureChange } from './protocol';
import { iriOf, nameOf } from './report';

// The checks of the shapes graph before the engine compiles it (ADR 0005, 0006): what the
// validator refuses, and which nodes of the shapes are blank nodes to the engine.

/** A refusal of the shapes graph: `InvalidShapesGraph`, a `400`. */
export class InvalidShapesGraph extends Error {}

function fail(message: string): never {
  throw new InvalidShapesGraph(message);
}

const allowed: ReadonlySet<string> = new Set(SHACL_CORE_PARAMETERS);
const LOGICAL = new Set(LOGICAL_PARAMETERS);
/** The parameters whose value is an IRI. */
const IRI_VALUED: readonly ShaclCoreParameter[] = [
  'class',
  'datatype',
  'nodeKind',
  'targetClass',
  'targetSubjectsOf',
  'targetObjectsOf',
];
/** The parameters that compare with a property, and the severity: an IRI as well. */
const IRI_VALUED_PROPERTIES: readonly ShaclCoreParameter[] = [
  'equals',
  'disjoint',
  'lessThan',
  'lessThanOrEquals',
  'severity',
];
const NODE_KINDS = [
  'IRI',
  'Literal',
  'BlankNode',
  'BlankNodeOrIRI',
  'BlankNodeOrLiteral',
  'IRIOrLiteral',
].map((kind) => SH + kind);
const COUNTS: readonly ShaclCoreParameter[] = [
  'minCount',
  'maxCount',
  'minLength',
  'maxLength',
  'qualifiedMinCount',
  'qualifiedMaxCount',
];
const BOOLEANS: readonly ShaclCoreParameter[] = [
  'deactivated',
  'closed',
  'uniqueLang',
  'qualifiedValueShapesDisjoint',
];
/** The parameters that a shape has at most once. */
const SINGLE_VALUED = (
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
  ] satisfies ShaclCoreParameter[]
).map((name) => SH + name);
/** The parameters of a property shape alone. */
const PROPERTY_ONLY = (
  [
    'minCount',
    'maxCount',
    'uniqueLang',
    'lessThan',
    'lessThanOrEquals',
    'qualifiedValueShape',
    'qualifiedMinCount',
    'qualifiedMaxCount',
  ] satisfies ShaclCoreParameter[]
).map((name) => SH + name);
/** The definitions of a path node: an operator, or `rdf:first` of a sequence. */
const PATH_DEFINITIONS = [...PATH_OPERATORS, RDF_FIRST];

// Whether a pattern can backtrack exponentially (ADR 0006). A JavaScript expression backtracks when
// a part that repeats (a quantifier with a maximum above one) holds a quantifier whose count
// varies, as in ^(a+)+$ or ^(a?){25}a{25}$: the repetitions can split a value in exponentially many
// ways. A part that is only optional (?), or a fixed count ({2}), cannot. More than 25 varying
// quantifiers in one pattern, and syntax the parser (ret, as safe-regex2 uses it) cannot read, such
// as lookbehind, which the XPath patterns of SHACL lack too, are refused as well. Overlapping
// alternatives (^(a|a)*$) and polynomial patterns (.*.*=.*) are not caught; the mutation timeout
// bounds them.
function riskyPattern(source: string): boolean {
  let tree: Tokens;
  try {
    tree = ret(source);
  } catch {
    return true;
  }
  let varying = 0;
  const work: Array<[Tokens, boolean]> = [[tree, false]];
  while (work.length) {
    const [node, repeated] = work.pop()!;
    let inside = repeated;
    if (node.type === types.REPETITION) {
      if (node.min !== node.max) {
        if (repeated) return true;
        varying++;
      }
      if (node.max > 1) inside = true;
    }
    const body = node.type === types.REPETITION ? node.value : node;
    for (const option of ('options' in body && body.options) || [])
      for (const child of option) work.push([child, inside]);
    for (const child of ('stack' in body && body.stack) || []) work.push([child, inside]);
  }
  return varying > 25;
}

// Whether a quad types its subject with the class IRI; a literal object of that spelling does not.
const isType = (q: Quad, iri: string) =>
  q.predicate.value === RDF_TYPE && q.object.termType === 'NamedNode' && q.object.value === iri;

/**
 * Checks the shapes graph and returns its quads: the triples of every shape, of the nodes of their
 * lists and paths, and every `rdfs:subClassOf` triple, which `sh:class` follows.
 */
export function checkShapes(dataset: Dataset): { quads: Quad[] } {
  const all = [...dataset];
  const bySubject = new Map<string, Quad[]>();
  // The shapes that have a shape as sh:property, by that shape.
  const parentsOf = new Map<string, string[]>();
  for (const q of all) {
    const a = bySubject.get(q.subject.value) || [];
    a.push(q);
    bySubject.set(q.subject.value, a);
    if (q.predicate.value === SH + 'property' && q.object.termType !== 'Literal') {
      const parents = parentsOf.get(q.object.value) || [];
      parents.push(q.subject.value);
      parentsOf.set(q.object.value, parents);
    }
  }
  const roots = new Set(
    all
      .filter(
        (q) =>
          (q.predicate.value.startsWith(SH) &&
            (allowed.has(q.predicate.value.slice(SH.length)) ||
              SHACL_EXTENSION_ROOTS.some((name) => q.predicate.value === SH + name))) ||
          (q.predicate.value === RDF_TYPE &&
            q.object.termType === 'NamedNode' &&
            [SH_NODE_SHAPE_URI, SH_PROPERTY_SHAPE_URI].includes(q.object.value)),
      )
      .map((q) => q.subject.value),
  );
  const shapeNodes = new Set<string>(),
    shapeQuads = new Set<Quad>();
  const graph: ListGraph<Term> = {
    objects: (node, predicate) =>
      (bySubject.get(node.value) || [])
        .filter((q) => q.predicate.value === predicate)
        .map((q) => q.object),
    isLiteral: (term) => term.termType === 'Literal',
  };
  // The members of a list of the shapes, which must be well-formed (rdf-list.ts).
  function list(head: Term): Term[] {
    const walk = walkList(head, graph);
    const defect = listDefect(walk);
    if (defect?.kind === 'malformed') fail('Malformed RDF list at ' + nameOf(defect.node));
    // A literal that spells the IRI of a list node is not that node.
    if (defect?.kind === 'literal') fail('Malformed RDF list at the literal ' + defect.term.value);
    if (defect?.kind === 'cycle') fail('Cyclic RDF list');
    for (const { node } of walk.nodes)
      (bySubject.get(node.value) || []).forEach((q) => shapeQuads.add(q));
    return listMembers(walk);
  }
  // The path forms that shacl-engine evaluates (its parsePath): one step, or a sequence of two or
  // more steps; a step is a predicate, one operator around a predicate (sh:inversePath,
  // sh:zeroOrOnePath, sh:zeroOrMorePath, sh:oneOrMorePath), or sh:alternativePath of predicates.
  // The engine reads any other operand as a predicate and finds no or too few values, so a
  // constraint on such a path would not be checked: an operator around another operator, a sequence
  // inside a step, an alternative with a member that is not a predicate. Those are refused (ADR
  // 0006, #116). within: undefined for the path itself, 'step' for a member of a sequence,
  // 'operand' where only a predicate is evaluated.
  function path(term: Term, within?: 'step' | 'operand', seen: ReadonlySet<string> = new Set()) {
    // An IRI is a predicate path; only a path node of the shapes (see shapeStructure) is a blank
    // node.
    if (term.termType === 'Literal') fail('Invalid SHACL path: the literal ' + term.value);
    if (term.termType === 'NamedNode') {
      // The engine reads rdf:nil as an empty sequence, whose value is the focus node itself.
      if (within === undefined && term.value === RDF_NIL)
        fail('Unsupported SHACL path: rdf:nil, which the engine reads as an empty sequence');
      return;
    }
    const qs = bySubject.get(term.value) || [];
    const definitions = qs.filter((q) => PATH_DEFINITIONS.includes(q.predicate.value));
    if (!definitions.length) fail('Invalid SHACL path');
    if (seen.has(term.value)) fail('Cyclic SHACL path');
    const next = new Set([...seen, term.value]);
    if (definitions.length !== 1) fail('Ambiguous SHACL path');
    if (within === 'operand')
      fail(
        'Unsupported SHACL path: a path operator or sequence where the engine evaluates only a predicate',
      );
    qs.forEach((q) => shapeQuads.add(q));
    const def = definitions[0]!;
    if (def.predicate.value === RDF_FIRST) {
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
  const objectsOf = (subject: string, name: string) =>
    (bySubject.get(subject) || [])
      .filter((q) => q.predicate.value === SH + name && q.object.termType !== 'Literal')
      .map((q) => q.object.value);
  // The shapes and the parents whose siblings are being visited, on the way to the current one.
  const active = new Set<string>(),
    activeParents = new Set<string>(),
    visitedParents = new Set<string>();
  // The sibling shapes of a disjoint qualified value shape, as the engine finds them (SHACL 4.7.3),
  // are the qualified value shapes of the other property shapes of each shape that has it as
  // sh:property. A disjoint shape refers to the qualified value shapes of all property shapes of
  // such a parent, its own included, to which it refers anyway: they are visited once for each
  // parent, not once for each of its disjoint shapes. `from` is the disjoint shape.
  function visitSiblings(parent: string, from: string) {
    if (activeParents.has(parent)) fail('Recursive shape dependency at ' + iriOf(from));
    if (visitedParents.has(parent)) return;
    visitedParents.add(parent);
    activeParents.add(parent);
    for (const property of objectsOf(parent, 'property'))
      for (const shape of objectsOf(property, 'qualifiedValueShape')) visit(shape);
    activeParents.delete(parent);
  }
  function visit(id: string) {
    if (active.has(id)) fail('Recursive shape dependency at ' + iriOf(id));
    if (shapeNodes.has(id)) return;
    shapeNodes.add(id);
    active.add(id);
    const qs = bySubject.get(id) || [];
    const refs: string[] = [],
      siblingParents: string[] = [];
    for (const q of qs) {
      shapeQuads.add(q);
      if (!q.predicate.value.startsWith(SH)) continue;
      const name = q.predicate.value.slice(SH.length);
      if (!allowed.has(name)) fail('Unsupported SHACL construct ' + q.predicate.value);
      const parameter = name as ShaclCoreParameter;
      if (IRI_VALUED.includes(parameter) && q.object.termType !== 'NamedNode')
        fail('SHACL ' + name + ' requires an IRI');
      if (parameter === 'nodeKind' && !NODE_KINDS.some((kind) => q.object.value === kind))
        fail('Unknown SHACL node kind');
      if (['pattern', 'flags'].includes(name) && q.object.datatype?.value !== XSD_STRING)
        fail('SHACL ' + name + ' requires a string');
      // The flags that SHACL defines and JavaScript shares. The engine compiles a pattern once per
      // shape and reuses it, so a stateful flag (g, y) would make the verdict depend on the order
      // of the values.
      if (name === 'flags' && !/^[ims]*$/.test(q.object.value))
        fail('SHACL flags support only i, m and s');
      if (
        COUNTS.includes(parameter) &&
        (!/^\d+$/.test(q.object.value) || q.object.datatype?.value !== XSD_INTEGER)
      )
        fail('Invalid SHACL count ' + name);
      if (
        BOOLEANS.includes(parameter) &&
        (q.object.datatype?.value !== XSD_BOOLEAN ||
          !['true', 'false', '1', '0'].includes(q.object.value))
      )
        fail('Invalid SHACL boolean ' + name);
      // A disjoint qualified value shape validates its values against the qualified value shapes
      // of its siblings as well, so it refers to them: a sibling that leads back to it makes the
      // shapes recursive. Without sh:qualifiedValueShape the engine reads no disjointness.
      if (
        name === 'qualifiedValueShapesDisjoint' &&
        ['true', '1'].includes(q.object.value) &&
        qs.some((each) => each.predicate.value === SH + 'qualifiedValueShape')
      )
        for (const parent of parentsOf.get(id) || []) siblingParents.push(parent);
      if (name === 'path') path(q.object);
      if (IRI_VALUED_PROPERTIES.includes(parameter) && q.object.termType !== 'NamedNode')
        fail('SHACL ' + name + ' requires an IRI');
      if (LIST_PARAMETERS.includes(q.predicate.value)) {
        const members = list(q.object);
        if (name === 'languageIn' && members.some((t) => t.datatype?.value !== XSD_STRING))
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
        if (LOGICAL.has(q.predicate.value) && members.some((t) => t.termType === 'Literal'))
          fail('Logical shape list members must be resources');
        if (LOGICAL.has(q.predicate.value)) for (const member of members) refs.push(member.value);
      }
      if (SHAPE_REFERENCES.includes(q.predicate.value)) {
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
        SINGLE_VALUED.includes(predicate) &&
        qs.filter((q) => q.predicate.value === predicate).length > 1
      )
        fail('Multiple SHACL parameter values for ' + predicate);
    }
    // A type is an IRI: a literal that spells a SHACL class is data, as everywhere in this check.
    if (qs.some((q) => isType(q, SH_PROPERTY_SHAPE_URI)) && paths.length !== 1)
      fail('Property shape requires exactly one path');
    if (qs.some((q) => isType(q, SH_NODE_SHAPE_URI)) && paths.length)
      fail('Node shape cannot have a path');
    if (!paths.length && qs.some((q) => PROPERTY_ONLY.includes(q.predicate.value)))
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
    for (const ref of refs) visit(ref);
    for (const parent of siblingParents) visitSiblings(parent, id);
    active.delete(id);
  }
  roots.forEach((root) => visit(root));
  // Reject extension declarations even if they have no conventional target.
  for (const q of all)
    if (
      (shapeNodes.has(q.subject.value) &&
        q.predicate.value.startsWith(SH) &&
        !allowed.has(q.predicate.value.slice(SH.length))) ||
      q.predicate.value === OWL_IMPORTS ||
      SHACL_REFUSED_CLASSES.some((name) => isType(q, SH + name))
    )
      fail('Unsupported SHACL/import construct ' + q.predicate.value);
  // sh:class includes rdfs:subClassOf semantics; preserve ontology triples for compilation.
  all.filter((q) => q.predicate.value === RDFS_SUBCLASS_OF).forEach((q) => shapeQuads.add(q));
  return { quads: [...shapeQuads] };
}

// OneDB has no blank nodes, so the RDF lists and paths of the shapes are stored under IRIs. These
// are the nodes the worker turns back into blank nodes: the nodes of the lists that sh:in, sh:and,
// sh:or, sh:xone, sh:languageIn and sh:ignoredProperties name, and the path nodes that sh:path
// reaches (sequence and alternative lists, inverse and repeated paths). An RDF list in the data
// stays an IRI, and so does an IRI with list triples that no shape names: a triple outside the
// shapes cannot change what they mean. Such a node may not occur as a predicate, where a blank node
// cannot stand.
export function shapeStructure(
  triples: readonly CoreTriple[],
  refusePredicates = true,
): Set<string> {
  const bySubject = new Map<string, CoreTriple[]>();
  // Only an IRI is a node of a list or path: a triple with the literal subject "L" is not about the
  // IRI L.
  for (const t of triples) {
    if (t.subject.type !== 'iri') continue;
    const a = bySubject.get(t.subject.value) || [];
    a.push(t);
    bySubject.set(t.subject.value, a);
  }
  const structural = new Set<string>();
  const graph: ListGraph<CoreTerm> = {
    objects: (node, predicate) =>
      (bySubject.get(node.value) || [])
        .filter((t) => t.predicate.value === predicate)
        .map((t) => t.object),
    isLiteral: (term) => term.type === 'literal',
  };
  // The nodes of a list are structural, and so is what the first member of each reaches as
  // `member`, before the walk goes on. A node that is structural already ends the walk
  // (rdf-list.ts), as it ends a path.
  function list(head: CoreTerm, member?: (node: CoreTerm) => void) {
    walkList(head, graph, structural, ({ firsts: [first] }) => {
      if (first && member) member(first);
    });
  }
  function path(node: CoreTerm): void {
    if (node.type !== 'iri' || structural.has(node.value)) return;
    const qs = bySubject.get(node.value) || [];
    if (qs.some((t) => t.predicate.value === RDF_FIRST)) return list(node, path);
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

// The triples that extend the structure from a node.
const NODE_STRUCTURE_PREDICATES = [RDF_FIRST, RDF_REST, ...PATH_OPERATORS];
// A triple by its three complete terms: a literal subject "L" is not the IRI L.
const termOf = (t: CoreTerm) => [t.type, t.value, t.datatype, t.language];
const tripleKey = (t: CoreTriple) =>
  JSON.stringify([termOf(t.subject), termOf(t.predicate), termOf(t.object)]);
// A write must not make a node part of the shapes' lists or paths while that node carries list or
// path triples that the write did not send itself (#163): a client without shapes:write could have
// planted them before any shape named the node. The structure before the write is that of the
// validated triples without those the write created, and with the deleted ones; a stored triple
// that the write sent again was there before. A triple counts as sent when the write inserted a
// triple with its content, so sending planted triples with the shape makes them part of it.
export function refuseTakeover(
  triples: readonly CoreTriple[],
  after: ReadonlySet<string>,
  change: StructureChange,
): void {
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
