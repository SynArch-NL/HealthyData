import type { CoreTerm, CoreTriple } from '../core-dataset';
import { SHACL_NAMESPACE as SH, XSD_STRING } from '../shacl.constants';
import {
  type CompiledConstraint,
  compareTerms,
  type ConformingShapes,
  countEachResult,
  type EachValueConstraint,
  type EngineReport,
  type EngineResult,
  type EngineShape,
  type EngineValidator,
  factory,
  identifyContexts,
  type LogicalConstraint,
  type NodePtr,
  PathList,
  replaceStep,
  type Term,
  toNT,
  validateEachVisit,
  Validator,
  type ValidatorOptions,
  type VisitedShape,
} from './engine';
import { beginPaths, PathEdgeLimit, takeStep } from './paths';
import type { WorkerRequest, WorkerResponse } from './protocol';
import { beginReport, budgetOf, contextId, endReport, keep, nameOf, sha256 } from './report';
import { checkShapes, InvalidShapesGraph, refuseTakeover, shapeStructure } from './shapes';

// A validation in the worker (ADR 0012): the shapes are checked, compiled once for as long as they
// stay the same, and the data validated against them, all of it or the focus nodes of an
// incremental validation.

identifyContexts(contextId);
replaceStep(takeStep);

/**
 * The worker's refusal of a validation that visits more shapes than the request allows (#102): a
 * visit is a validation of a shape at a focus node or a value node.
 */
export class ShapeVisitLimit extends Error {
  constructor() {
    super('The validation visited more shapes than its limit');
  }
}

// The nodes at which the current validation found that a shape conforms (#312), by their IRIs. It
// keeps no results, so a shape that fails at a node is validated there again. Nor does it keep a
// literal: the visits multiply below a node that many others reach, and few triples lead on from a
// literal, so a key for each would cost memory and save little.
const conformingNodes = new Map<VisitedShape, Set<string>>();
/** The shapes that the current validation knows to conform at a node, none when it starts. */
export const conforming: ConformingShapes = {
  has: (shape, { termType, value }) =>
    termType === 'NamedNode' && conformingNodes.get(shape)?.has(value) === true,
  add: (shape, { termType, value }) => {
    if (termType !== 'NamedNode') return;
    const nodes = conformingNodes.get(shape);
    if (nodes) nodes.add(value);
    else conformingNodes.set(shape, new Set([value]));
  },
};

// The visits of shapes that the current validation may still make. The engine validates a shape
// wherever a validation reaches it, unless it is known to conform there (validateEachVisit), so
// their number grows with the routes from the targets to each shape that fails, that branches side
// by side reach, or that applies at a literal: it doubles with each level of such shapes that reach
// the next level twice.
// Once a validation is over its bound, every later visit of it fails as well, also one that the
// engine has started beside the visit that failed.
let visitsLeft = Infinity;
validateEachVisit(() => {
  visitsLeft -= 1;
  if (visitsLeft < 0) throw new ShapeVisitLimit();
}, conforming);

/**
 * The worker's refusal of a validation that holds more results than the request allows (#302),
 * nested results included.
 */
export class ResultLimit extends Error {
  constructor() {
    super('The validation held more results than its limit');
  }
}

// The results that the current validation may still hold. The engine builds the results of a
// validation, and the worker holds them until its report keeps SHACL_MAX_REPORT_RESULTS of them, so
// their number decides the worker's heap. A result that the engine drops, because the constraint
// whose nested validation built it holds, is given back with the results it holds. As with the
// visits, every later result of a validation over its bound fails too.
let resultsLeft = Infinity;
// The results that a verdict has kept, and those given back. A qualified shape hands the same
// results to its sh:qualifiedMaxCount and its sh:qualifiedMinCount: they are kept when either does
// not hold, whichever comes first, and a result held by two others is given back once.
let kept = new WeakSet<EngineResult>(),
  givenBack = new WeakSet<EngineResult>();
function takeResults(count: number): void {
  resultsLeft -= count;
  if (resultsLeft < 0) throw new ResultLimit();
}
countEachResult(
  () => takeResults(1),
  (holds, results) => {
    for (const result of results) {
      if (holds) {
        if (!kept.has(result)) resultsLeft += giveBack(result);
      } else {
        if (givenBack.has(result)) takeResults(takeBack(result));
        kept.add(result);
      }
    }
  },
);

/** Gives back `result` and the results it holds, at any depth, that are not given back yet. */
function giveBack(result: EngineResult): number {
  let count = 0;
  const pending = [result];
  for (let next = pending.pop(); next; next = pending.pop()) {
    if (givenBack.has(next)) continue;
    givenBack.add(next);
    count += 1;
    for (const nested of next.results) pending.push(nested);
  }
  return count;
}

/** Takes back the given-back results among `result` and the results it holds, at any depth. */
function takeBack(result: EngineResult): number {
  let count = 0;
  const pending = [result];
  for (let next = pending.pop(); next; next = pending.pop()) {
    if (givenBack.delete(next)) count += 1;
    for (const nested of next.results) pending.push(nested);
  }
  return count;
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

// sh:hasValue, sh:equals, sh:disjoint, sh:lessThan and sh:lessThanOrEquals in place of the
// engine's, which read one value of the parameter: with two, it fails on sh:hasValue and compares
// the others with the values of every predicate of the focus node. In SHACL Core each value is a
// constraint of its own (§2.1.1), so the worker runs the engine's check once for each value, with
// that value in its results (#78). The checks are those of the engine (lib/validations/other.js
// and pair.js), with the same components, arguments, messages, values and order, so a shape with
// one value has the engine's report. test(false, …) is the engine's violation(…); its debug
// results, which it adds only with an option that the worker does not set, are left out.
// It defines only the entries that the engine's check defines, so that the engine awaits the same
// steps as for its own check: it runs the branches of sh:or, sh:xone, sh:and and the qualified
// shapes at the same time. While the engine replayed the results of a shape that two branches
// share, an entry more let a branch take them before the shape's check had recorded them (#102).
function eachValue(name: string, compile: (value: Term) => EachValueConstraint) {
  return (shape: EngineShape): EachValueConstraint => {
    const constraints = shape.ptr.out([factory.namedNode(SH + name)]).terms.map(compile);
    const compiled: EachValueConstraint = {};
    if (constraints.some((constraint) => constraint.node))
      compiled.node = (context) => {
        for (const constraint of constraints) constraint.node?.(context);
      };
    if (constraints.some((constraint) => constraint.property))
      compiled.property = (context) => {
        for (const constraint of constraints) constraint.property?.(context);
      };
    if (constraints.some((constraint) => constraint.generic))
      compiled.generic = (context) => {
        for (const constraint of constraints) constraint.generic?.(context);
      };
    return compiled;
  };
}
// Whether two terms are the same, as the engine's RDF/JS terms compare them (their equals).
const same = (a: Term, b: Term) =>
  a.termType === b.termType &&
  a.value === b.value &&
  (a.termType !== 'Literal' ||
    (a.language === b.language && a.datatype!.value === b.datatype!.value));
// Terms each once, in the order in which they first come, as the engine's TermSet has them.
const termSet = (terms: readonly Term[]) => new Map(terms.map((term) => [toNT(term), term]));
const compileHasValue = eachValue('hasValue', (hasValue) => {
  const component = factory.namedNode(SH + 'HasValueConstraintComponent');
  return {
    node: (context) =>
      context.test(same(hasValue, context.valueOrNode.term), component, {
        args: { hasValue },
        message: [factory.literal('Value must be {$hasValue}')],
      }),
    property: (context) =>
      context.test(
        Array.from(context.values).some((value) => same(hasValue, value.term)),
        component,
        { args: { hasValue }, message: [factory.literal('Missing expected value {$hasValue}')] },
      ),
  };
});
const compileDisjoint = eachValue('disjoint', (disjoint) => {
  const component = factory.namedNode(SH + 'DisjointConstraintComponent');
  return {
    generic: (context) => {
      const { focusNode, valueOrNode } = context;
      const matches = focusNode.dataset.match(focusNode.term, disjoint, valueOrNode.term, null);
      context.test([...matches].length === 0, component, {
        args: { disjoint },
        message: [factory.literal('Value node must not also be one of the values of {$disjoint}')],
        value: valueOrNode,
      });
    },
  };
});
const compileEquals = eachValue('equals', (equals) => {
  const component = factory.namedNode(SH + 'EqualsConstraintComponent');
  const message = () => [factory.literal('Must have same values as {$equals}')];
  return {
    node: (context) => {
      const { focusNode } = context;
      const references = focusNode.out([equals]).terms;
      const notEqual = references.filter((term) => !same(term, focusNode.term));
      context.test(references.length !== 0 && notEqual.length === 0, component, {
        args: { equals },
        message: message(),
        value: notEqual[0] ? (focusNode.node([notEqual[0]]) as NodePtr) : focusNode,
      });
    },
    property: (context) => {
      const references = termSet(context.focusNode.out([equals]).terms);
      const values = termSet(context.values.terms);
      const differences = [
        ...[...values].filter(([key]) => !references.has(key)),
        ...[...references].filter(([key]) => !values.has(key)),
      ];
      for (const [, value] of differences)
        context.test(false, component, {
          args: { equals },
          message: message(),
          value: context.focusNode.node([value]) as NodePtr,
        });
    },
  };
});
// sh:lessThan and sh:lessThanOrEquals: each value of the path against each value of the parameter.
function comparison(
  name: string,
  component: string,
  message: string,
  fails: (c: number) => boolean,
) {
  return eachValue(name, (reference) => {
    const constraintComponent = factory.namedNode(SH + component);
    return {
      property: (context) => {
        const references = context.focusNode.out([reference]).terms;
        for (const value of context.values)
          for (const other of references) {
            const c = compareTerms(value.term, other);
            if (c === null || fails(c))
              context.test(false, constraintComponent, {
                args: { [name]: reference },
                message: [factory.literal(message)],
                value,
              });
          }
      },
    };
  });
}
const compileLessThan = comparison(
  'lessThan',
  'LessThanConstraintComponent',
  'Value is not less than value of {$lessThan}',
  (c) => c >= 0,
);
const compileLessThanOrEquals = comparison(
  'lessThanOrEquals',
  'LessThanOrEqualsConstraintComponent',
  'Value is not less than or equal to value of {$lessThanOrEquals}',
  (c) => c > 0,
);
/** The constraints that the worker runs for each value of their parameter, by the parameter. */
export const EACH_VALUE_CONSTRAINTS: ValidatorOptions['validations'] = [
  [factory.namedNode(SH + 'hasValue'), compileHasValue],
  [factory.namedNode(SH + 'equals'), compileEquals],
  [factory.namedNode(SH + 'disjoint'), compileDisjoint],
  [factory.namedNode(SH + 'lessThan'), compileLessThan],
  [factory.namedNode(SH + 'lessThanOrEquals'), compileLessThanOrEquals],
];

// sh:and, sh:or and sh:xone in place of the engine's, which joins the members of every list of the
// parameter on a shape into one list: with two lists of sh:or, a node that conforms to a member of
// either list conformed. In SHACL Core each list is a constraint of its own (§2.1.1), so the worker
// runs the engine's check once for each list, in the order of the values (#301). The checks are
// those of the engine (lib/validations/logical.js), with the same components, values, nested
// results and order, so a shape with one list has the engine's report. Of sh:or they take the
// engine's branch for details, which the worker always asks for: it validates every member, where
// the engine stops at the first that conforms without them. Like the engine's checks, they define
// only `generic` (see eachValue).
function eachList(
  name: string,
  component: string,
  conforms: (reports: readonly EngineReport[]) => boolean,
): ValidatorOptions['validations'][number] {
  const parameter = factory.namedNode(SH + name);
  const constraintComponent = factory.namedNode(SH + component);
  return [
    parameter,
    (shape): LogicalConstraint => {
      const lists = Array.from(shape.ptr.out([parameter]), (list) =>
        Array.from(list.list()!, (member) => shape.validator.shape(member)),
      );
      return {
        generic: async (context) => {
          for (const members of lists) {
            const reports = await Promise.all(
              members.map(
                async (member) =>
                  (
                    await member.validate(
                      context.create({ child: true, focusNode: context.valueOrNode }),
                    )
                  ).report,
              ),
            );
            context.test(conforms(reports), constraintComponent, {
              results: reports.flatMap((report) => report.results),
              value: context.valueOrNode,
            });
          }
        },
      };
    },
  ];
}
/** The constraints that the worker runs for each list of their parameter, by the parameter. */
export const EACH_LIST_CONSTRAINTS: ValidatorOptions['validations'] = [
  eachList('and', 'AndConstraintComponent', (reports) =>
    reports.every((report) => report.conforms),
  ),
  eachList('or', 'OrConstraintComponent', (reports) => reports.some((report) => report.conforms)),
  eachList(
    'xone',
    'XoneConstraintComponent',
    (reports) => reports.filter((report) => report.conforms).length === 1,
  ),
];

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

/**
 * Validates `request` and sends the answer: the result, the refusal of the shapes
 * (`InvalidShapesGraph`), the end of a validation whose paths followed more edges, that visited
 * more shapes or that held more results than its bound (`ValidationWorkLimit`), or any other
 * error as an engine failure.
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
    maxShapeVisits,
    maxHeldResults,
  }: WorkerRequest,
  send: (response: WorkerResponse) => void,
): Promise<void> {
  try {
    beginPaths(maxPathEdges);
    visitsLeft = maxShapeVisits;
    conformingNodes.clear();
    resultsLeft = maxHeldResults;
    kept = new WeakSet();
    givenBack = new WeakSet();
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
    const quads = triples.map(quad);
    // The data of an incremental validation is empty when the dataset has nothing that its focus
    // nodes read, as when a change deletes the last triple of a target node. The engine skips every
    // shape on an empty graph (ShapeValidator), also one that asks for a triple (#74). So the graph
    // gets a triple that says nothing: its subject and object are a blank node, which no focus node
    // is and no path from one comes to.
    if (focus && quads.length === 0) {
      const none = factory.blankNode('none');
      quads.push(factory.quad(none, factory.namedNode('urn:healthydata:onedb:meta:none'), none));
    }
    const data = factory.dataset(quads);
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
          ...EACH_VALUE_CONSTRAINTS,
          ...EACH_LIST_CONSTRAINTS,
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
    const reportResults: EngineResult[] = [];
    for (const shape of [...validator.shapes.values()]) {
      const targets = (await shape.resolveTargets(targetContext)).terms.filter(counts);
      if (shape.deactivated || targets.length === 0) continue;
      appliedShapeIds.push(nameOf(shape.ptr.term));
      // One at a time: a spread passes each result as an argument, and V8 refuses a call with more
      // arguments than its stack holds.
      if (focusSet)
        for (const result of (
          await validator.validate({ dataset: data, terms: targets }, [shape.ptr])
        ).results)
          reportResults.push(result);
    }
    if (!focusSet)
      for (const result of (await validator.validate({ dataset: data })).results)
        reportResults.push(result);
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
    const message = error instanceof Error ? error.message : String(error);
    const limit =
      error instanceof PathEdgeLimit
        ? 'pathEdges'
        : error instanceof ShapeVisitLimit
          ? 'shapeVisits'
          : error instanceof ResultLimit
            ? 'results'
            : undefined;
    send({
      error: limit
        ? { code: 'ValidationWorkLimit', message, limit }
        : {
            code:
              error instanceof InvalidShapesGraph
                ? 'InvalidShapesGraph'
                : 'ValidationEngineFailure',
            message,
          },
    });
  } finally {
    // So that they take no memory while the worker waits, or reads the data of the next validation.
    // Branches that still run after a bound ended the validation can add a few, until it starts.
    conformingNodes.clear();
    endReport();
  }
}
