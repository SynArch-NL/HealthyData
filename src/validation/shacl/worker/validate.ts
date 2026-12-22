import type { CoreTerm, CoreTriple } from '../core-dataset';
import { SHACL_NAMESPACE as SH, XSD_STRING } from '../shacl.constants';
import {
  type CompiledConstraint,
  type EngineContext,
  type EngineResult,
  type EngineShape,
  type EngineValidator,
  factory,
  identifyContexts,
  PathList,
  replaceShapeValidation,
  replaceStep,
  type Term,
  toNT,
  Validator,
} from './engine';
import { beginPaths, PathEdgeLimit, takeStep } from './paths';
import type { WorkerRequest, WorkerResponse } from './protocol';
import {
  beginReport,
  budgetOf,
  contextId,
  endReport,
  keep,
  nameOf,
  setDetailParts,
  sha256,
} from './report';
import { checkShapes, InvalidShapesGraph, refuseTakeover, shapeStructure } from './shapes';

// A validation in the worker (ADR 0012): the shapes are checked, compiled once for as long as they
// stay the same, and the data validated against them, all of it or the focus nodes of an
// incremental validation.

identifyContexts(contextId);
replaceStep(takeStep);
replaceShapeValidation(validateShape);

// The validations of the shapes in a run of the validator, by the text that tells them apart, with
// the results of each. A run is one `validate` of the engine, which keeps one `processed` for it.
const runs = new WeakMap<object, Map<string, Promise<readonly EngineResult[]>>>();

/**
 * Validates a shape at the focus node of a context once in a run of the validator, as the engine
 * does, and gives every context that reaches it again all of its results (#102, #76). The engine
 * remembers each pair of a shape and a focus node, with the paths of the value (`contextId` in
 * report.ts). It replayed only the results of the shape's own constraints, not those of its nested
 * property shapes, so a shape that had failed only through those conformed the second time. Here
 * a validation gets a report of its own, whose results go to every context that reaches the shape
 * again, also while it runs: the engine validates the members of `sh:and`, `sh:or` and `sh:xone`
 * and the qualified values side by side. Waiting for it never waits for itself: no shape reaches
 * itself, as checkShapes refuses a recursive shape, also through the siblings of a disjoint
 * qualified value shape.
 *
 * A validation hands each distinct result on once. Its nested property shapes add their results to
 * its report, and two of them can reach one shape: their results are then the same, and without
 * this the results that a shape hands on would double with each level of such nesting.
 */
async function validateShape(this: EngineShape, context: EngineContext): Promise<EngineContext> {
  // One at a time: a shape can have more results than a call takes arguments.
  for (const result of await resultsOf(this, context)) context.report.results.push(result);
  return context;
}

/** The distinct results of `shape` at the focus node of `context`, validated once in a run. */
function resultsOf(shape: EngineShape, context: EngineContext): Promise<readonly EngineResult[]> {
  let run = runs.get(context.processed);
  if (!run) runs.set(context.processed, (run = new Map()));
  const id = context.id({ shape });
  let results = run.get(id);
  if (!results) {
    const own = context.create({ child: true });
    results = shape.shapeValidator
      .validate(own)
      .then(() =>
        own.report.results.length > 1 ? [...new Set(own.report.results)] : own.report.results,
      );
    run.set(id, results);
  }
  return results;
}

// The validator of the shapes of the last validation, by a hash of their triples.
let cachedHash: string | undefined, cachedValidator: EngineValidator | undefined;

// The identity of a term, as termKey in core-incremental.ts gives it: kind and value, and a
// literal's language or else its datatype. A node of the shapes' lists and paths counts by its IRI.
const keyOf = (t: Term) =>
  JSON.stringify(
    t.termType === 'Literal'
      ? ['literal', t.value, t.language ? '@' + t.language : t.datatype!.value]
      : ['iri', nameOf(t)],
  );

// sh:in and sh:languageIn in place of the engine's, with the same verdicts. The engine joins the
// members into one text for each result, for the message; here a result has the list itself, and
// messageField makes the text when it fits. A language matches as a prefix (ADR 0006).
// One member at a time: each of grapoi's items holds the path to it from the shape, so keeping
// them all would cost memory that grows with the square of the list's length (#259).
const members = (shape: EngineShape, name: string) =>
  Array.from(shape.ptr.out([factory.namedNode(SH + name)]).list()!, (item) => item.term!);
const listConstraint = (
  component: string,
  message: string,
  test: (term: Term) => boolean,
  args: Record<string, unknown>,
): CompiledConstraint => ({
  generic: (context) =>
    context.test(test(context.valueOrNode.term), factory.namedNode(SH + component), {
      args,
      message: [factory.literal(message)],
      value: context.valueOrNode,
    }),
});
function compileIn(shape: EngineShape): CompiledConstraint {
  const terms = new Map(members(shape, 'in').map((term) => [toNT(term), term]));
  return listConstraint(
    'InConstraintComponent',
    'Value is not in {$in}',
    (term) => terms.has(toNT(term)),
    { in: [...terms.values()] },
  );
}
function compileLanguageIn(shape: EngineShape): CompiledConstraint {
  const tags = new Map(members(shape, 'languageIn').map((term) => [term.value, term]));
  return listConstraint(
    'LanguageInConstraintComponent',
    'Language does not match any of {$languageIn}',
    ({ language }) =>
      Boolean(language) && [...tags.keys()].some((tag) => language!.startsWith(tag)),
    { languageIn: [...tags.values()] },
  );
}
// sh:pattern in place of the engine's, which tests the value of every term. The value of a blank
// node, a node of the shapes' lists and paths, is its label, a hash of its IRI that no report
// shows; in SHACL a blank node violates every pattern, as it does every sh:minLength and
// sh:maxLength (#221, ADR 0006).
function compilePattern(shape: EngineShape): CompiledConstraint {
  const parameter = (name: string) => shape.ptr.out([factory.namedNode(SH + name)]).value;
  const pattern = parameter('pattern'),
    flags = parameter('flags'),
    regex = new RegExp(pattern!, flags);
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

// The qualified value shapes of the property shapes of a parent shape, each once: a disjoint one
// among them has the others as its sibling shapes (SHACL 4.7.3). Found once for each parent of a
// validator, as one list for each set of them, which parents with the same shapes share.
type QualifiedShapes = readonly EngineShape[];

// A number for each shape and each list of shapes, and one list for each set of members in a
// validator, by their numbers.
const numbers = new WeakMap<object, number>();
let numbered = 0;
const interned = new WeakMap<object, Map<string, readonly object[]>>();
function intern<T extends object>(validator: object, members: readonly T[]): readonly T[] {
  let lists = interned.get(validator);
  if (!lists) interned.set(validator, (lists = new Map()));
  const key = members
    .map((member) => {
      let number = numbers.get(member);
      if (number === undefined) numbers.set(member, (number = ++numbered));
      return number;
    })
    .sort((a, b) => a - b)
    .join(' ');
  let list = lists.get(key);
  if (!list) lists.set(key, (list = members));
  return list as readonly T[];
}

const qualifiedShapes = new WeakMap<object, Map<string, QualifiedShapes>>();
function qualifiedShapesOf(shape: EngineShape, parent: Term): QualifiedShapes {
  let byParent = qualifiedShapes.get(shape.validator);
  if (!byParent) qualifiedShapes.set(shape.validator, (byParent = new Map()));
  let shapes = byParent.get(toNT(parent));
  if (!shapes) {
    const iri = (name: string) => factory.namedNode(SH + name);
    shapes = intern(shape.validator, [
      ...new Set(
        shape.ptr
          .node([parent])
          .out([iri('property')])
          .out([iri('qualifiedValueShape')])
          .terms.map((term) => shape.validator.shape(shape.ptr.node([term]))),
      ),
    ]);
    byParent.set(toNT(parent), shapes);
  }
  return shapes;
}

// The qualified value shapes of all parents of a disjoint shape, each once, from the lists of its
// parents: its own value shape and its siblings. Found once for each set of lists, from the longest
// list and the shapes of the others that it does not have, so that a list that parents share is not
// read again for each of their shapes. The shapes of a list, for that.
const unions = new WeakMap<object, QualifiedShapes>();
const membersOf = new WeakMap<QualifiedShapes, ReadonlySet<EngineShape>>();
function unionOf(validator: object, lists: readonly QualifiedShapes[]): QualifiedShapes {
  if (lists.length < 2) return lists[0] ?? [];
  let union = unions.get(lists);
  if (!union) {
    const longest = lists.reduce((a, b) => (b.length > a.length ? b : a));
    let members = membersOf.get(longest);
    if (!members) membersOf.set(longest, (members = new Set(longest)));
    const more = new Set<EngineShape>();
    for (const list of lists)
      if (list !== longest) for (const shape of list) if (!members.has(shape)) more.add(shape);
    union = more.size > 0 ? intern(validator, [...longest, ...more]) : longest;
    unions.set(lists, union);
  }
  return union;
}

// What a run of the validator knows at a value of a disjoint qualified value shape: the results of
// each shape validated there, how many shapes of a list the value conforms to, and the results of
// the shapes of a list together. One for each value with its focus node and the paths of the value,
// which the text by which the engine tells validations apart names: every disjoint shape that
// reaches the value shares it, whichever its parents are.
interface Point {
  /** The results of each shape validated there, or their promise until it is validated. */
  readonly results: Map<EngineShape, readonly EngineResult[] | Promise<readonly EngineResult[]>>;
  readonly conforming: Map<QualifiedShapes, Promise<number>>;
  readonly details: Map<QualifiedShapes, readonly EngineResult[]>;
}
const points = new WeakMap<object, Map<string, Point>>();
// A shape that is none: the text of a context with it names the focus node and the paths of the
// value only.
const NO_SHAPE = { ptr: { term: factory.blankNode('point') } } as unknown as EngineShape;
function pointAt(context: EngineContext): Point {
  let run = points.get(context.processed);
  if (!run) points.set(context.processed, (run = new Map()));
  const id = context.id({ shape: NO_SHAPE });
  let point = run.get(id);
  if (!point)
    run.set(id, (point = { results: new Map(), conforming: new Map(), details: new Map() }));
  return point;
}
const isPoint = (part: readonly EngineResult[] | Point): part is Point => !Array.isArray(part);

/** The results of `shape` at a point, validated once in the run, as by {@link resultsOf}. */
function resultsAt(point: Point, shape: EngineShape, context: EngineContext) {
  let results = point.results.get(shape);
  if (!results) {
    results = resultsOf(shape, context).then((settled) => {
      point.results.set(shape, settled);
      return settled;
    });
    point.results.set(shape, results);
  }
  return results;
}

// How many shapes of a list the value at a point conforms to. They are validated one after another:
// the values of a property shape are validated side by side, and all shapes of all of them at once
// would hold the memory of all those validations together.
function conformingAt(point: Point, shapes: QualifiedShapes, context: EngineContext) {
  let conforming = point.conforming.get(shapes);
  if (!conforming) {
    conforming = (async () => {
      let count = 0;
      for (const shape of shapes) {
        const results = resultsAt(point, shape, context);
        if (conforms(results instanceof Promise ? await results : results)) count++;
      }
      return count;
    })();
    point.conforming.set(shapes, conforming);
  }
  return conforming;
}

// The results at a point of the shapes of a list: for a disjoint shape whose own value shape and
// siblings they are, the results of those at the value. Made once for each point and list, when the
// details of a count are read; every shape of the list has been validated there by then.
function detailsAt(point: Point, shapes: QualifiedShapes): readonly EngineResult[] {
  let details = point.details.get(shapes);
  if (!details) {
    const all: EngineResult[] = [];
    for (const shape of shapes)
      for (const result of point.results.get(shape) as readonly EngineResult[]) all.push(result);
    point.details.set(shapes, (details = all));
  }
  return details;
}

// Whether results conform, as the engine's report counts them: none has the severity of a
// violation, a warning or an info.
const SEVERITIES = new Set(['Violation', 'Warning', 'Info'].map((name) => SH + name));
const conforms = (results: readonly EngineResult[]) =>
  !results.some(
    ({ severity }) => severity.termType === 'NamedNode' && SEVERITIES.has(severity.value),
  );

// sh:qualifiedValueShape in place of the engine's, with the same results, as it gives them with
// details: the count, and for each value the results of the value shape and, for a disjoint one,
// of its sibling shapes (ADR 0006). The qualified value shapes of the parents of a disjoint one are
// found once, and a value is validated once in a run against each of them, whichever disjoint
// shapes and parents have it: it conforms to a sibling when it conforms to more of them than its
// own value shape. A count that fails gives its details in parts, one for each value, which the
// report reads as far as it keeps them; where a part is the results of the value shape and the
// siblings at a value, every count with the same qualified value shapes shares it.
export function compileQualifiedValueShape(shape: EngineShape): CompiledConstraint {
  const iri = (name: string) => factory.namedNode(SH + name);
  const parameter = (name: string) => shape.ptr.out([iri(name)]).term;
  const count = (name: string) => {
    const term = parameter(name);
    return term ? parseInt(term.value) : null;
  };
  const valueShape = shape.validator.shape(shape.ptr.out([iri('qualifiedValueShape')]));
  const disjoint = ['true', '1'].includes(parameter('qualifiedValueShapesDisjoint')?.value ?? '');
  const maxCount = count('qualifiedMaxCount'),
    minCount = count('qualifiedMinCount');
  // The qualified value shapes of the parents of a disjoint shape: its own and its siblings.
  let qualified: QualifiedShapes | undefined;
  const qualifiedOf = () =>
    (qualified ??= disjoint
      ? unionOf(
          shape.validator,
          intern(shape.validator, [
            ...new Set(
              shape.ptr
                .in([iri('property')])
                .terms.map((parent) => qualifiedShapesOf(shape, parent)),
            ),
          ]),
        )
      : []);
  const args = { qualifiedValueShape: valueShape.ptr.term, qualifiedValueShapesDisjoint: disjoint };
  return {
    property: async (context) => {
      const shapes = qualifiedOf();
      const siblings = shapes.length > 1;
      // For each value, in their order: the results of the value shape, or the point where those
      // of the value shape and its siblings are.
      const parts: (readonly EngineResult[] | Point)[] = [];
      const counted = await Promise.all(
        [...context.values].map(async (value, i) => {
          const at = context.create({ focusNode: value, value });
          if (!siblings) {
            const own = await resultsOf(valueShape, at);
            parts[i] = own;
            return conforms(own);
          }
          const point = pointAt(at);
          const own = await resultsAt(point, valueShape, at);
          if (!conforms(own)) {
            parts[i] = own;
            return false;
          }
          parts[i] = point;
          return (await conformingAt(point, shapes, at)) === 1;
        }),
      );
      const number = counted.filter(Boolean).length;
      const partsOf = () => parts.map((part) => (isPoint(part) ? detailsAt(part, shapes) : part));
      let details: readonly EngineResult[] | undefined;
      const detailsOf = () => {
        if (!details) {
          const all = partsOf().filter((part) => part.length > 0);
          details = all.length === 1 ? all[0]! : all.flat();
        }
        return details;
      };
      const test = (success: boolean, name: string, count: object, message: string) => {
        context.test(success, iri(name), {
          args: { ...count, ...args },
          message: [factory.literal(message)],
          results: [],
        });
        // The result of a test that fails is the last of the report. The report reads its details
        // in their parts, as far as it keeps them; any other reader gets them all, made when read.
        if (!success) {
          const result = context.report.results.at(-1)!;
          setDetailParts(result, partsOf);
          Object.defineProperty(result, 'results', {
            configurable: true,
            enumerable: true,
            get: detailsOf,
          });
        }
      };
      if (maxCount !== null)
        test(
          number <= maxCount,
          'QualifiedMaxCountConstraintComponent',
          { qualifiedMaxCount: maxCount },
          'More than {$qualifiedMaxCount} values have shape {$qualifiedValueShape}',
        );
      if (minCount !== null)
        test(
          number >= minCount,
          'QualifiedMinCountConstraintComponent',
          { qualifiedMinCount: minCount },
          'Less than {$qualifiedMinCount} values have shape {$qualifiedValueShape}',
        );
    },
  };
}

/**
 * Validates `request` and sends the answer: the result, the refusal of the shapes
 * (`InvalidShapesGraph`), the end of a validation whose paths followed more edges than its bound
 * (`ValidationWorkLimit`), or any other error as an engine failure.
 */
export async function validate(
  {
    triples,
    explicitShapes,
    subject,
    inspect,
    focus,
    change,
    maxResults,
    maxPathEdges,
  }: WorkerRequest,
  send: (response: WorkerResponse) => void,
): Promise<void> {
  try {
    beginPaths(maxPathEdges);
    const structuralNodes = shapeStructure([...triples, ...(explicitShapes || [])]);
    if (change) refuseTakeover(triples, structuralNodes, change);
    beginReport(structuralNodes);
    const term = (t: CoreTerm): Term =>
      t.type === 'iri'
        ? structuralNodes.has(t.value)
          ? factory.blankNode(sha256(t.value))
          : factory.namedNode(t.value)
        : t.language
          ? factory.literal(t.value, t.language)
          : factory.literal(t.value, factory.namedNode(t.datatype || XSD_STRING));
    const quad = (t: CoreTriple) =>
      factory.quad(term(t.subject), term(t.predicate), term(t.object));
    const data = factory.dataset(triples.map(quad));
    const source = explicitShapes ? factory.dataset(explicitShapes.map(quad)) : data;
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
    if (hash !== cachedHash || !cachedValidator) {
      cachedValidator = new Validator(factory.dataset(shapes.quads), {
        factory,
        details: true,
        validations: [
          [factory.namedNode(SH + 'pattern'), compilePattern],
          [factory.namedNode(SH + 'in'), compileIn],
          [factory.namedNode(SH + 'languageIn'), compileLanguageIn],
          [factory.namedNode(SH + 'qualifiedValueShape'), compileQualifiedValueShape],
        ],
      });
      cachedHash = hash;
    }
    const validator = cachedValidator;
    const targetContext = { focusNode: new PathList({ dataset: data, factory }) };
    // With focus nodes (incremental validation), the data is a subgraph around them. Each shape
    // validates only its targets among them, with everything that follows from them, such as the
    // results of nested shapes, which name a value node as focus node. A focus node is a term: a
    // literal target is validated when that literal is a focus node, not an IRI of its spelling.
    const focusSet = focus ? new Set(focus.map((t) => keyOf(term(t)))) : undefined;
    const counts = (t: Term) =>
      (!subject || nameOf(t) === subject) && (!focusSet || focusSet.has(keyOf(t)));
    const appliedShapeIds: string[] = [];
    // One result at a time: a report can have more results than a call takes arguments.
    const reportResults: EngineResult[] = [];
    const append = (results: readonly EngineResult[]) => {
      for (const result of results) reportResults.push(result);
    };
    for (const shape of [...validator.shapes.values()]) {
      const targets = (await shape.resolveTargets(targetContext)).terms.filter(counts);
      if (shape.deactivated || targets.length === 0) continue;
      appliedShapeIds.push(nameOf(shape.ptr.term));
      if (focusSet)
        append((await validator.validate({ dataset: data, terms: targets }, [shape.ptr])).results);
    }
    if (!focusSet) append((await validator.validate({ dataset: data })).results);
    // For one subject (the resolved route), the report and its verdicts are those of that
    // subject.
    const relevant = subject
      ? reportResults.filter((r) => nameOf(r.focusNode.term) === subject)
      : reportResults;
    const violations = relevant.filter((r) => r.severity.value === SH + 'Violation');
    // Violations first: the report keeps what blocks a write when it has to leave results out.
    const budget = budgetOf(maxResults);
    const errors = keep(violations, budget);
    const warnings = keep(
      relevant.filter((r) => r.severity.value !== SH + 'Violation'),
      budget,
    );
    const shapeSubjects = new Set(shapes.quads.map((q) => q.subject.value));
    send({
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
    // The engine compiles each shape once, when it first uses it, and a compile that an error ends
    // stays empty. So a validation that ends with an error leaves no validator for the next: that
    // one compiles the shapes again.
    cachedHash = undefined;
    cachedValidator = undefined;
    // Only the worker's own refusals pass their codes; anything else, a Node error code included,
    // is an engine failure.
    send({
      error: {
        code:
          error instanceof InvalidShapesGraph
            ? 'InvalidShapesGraph'
            : error instanceof PathEdgeLimit
              ? 'ValidationWorkLimit'
              : 'ValidationEngineFailure',
        message: error instanceof Error ? error.message : String(error),
      },
    });
  } finally {
    endReport();
  }
}
