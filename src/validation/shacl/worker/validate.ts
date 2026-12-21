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
  type NodePtr,
  PathList,
  replaceShapeValidation,
  replaceStep,
  type Term,
  toNT,
  Validator,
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
  let run = runs.get(context.processed);
  if (!run) runs.set(context.processed, (run = new Map()));
  const id = context.id({ shape: this });
  let results = run.get(id);
  if (!results) {
    const own = context.create({ child: true });
    results = this.shapeValidator
      .validate(own)
      .then(() =>
        own.report.results.length > 1 ? [...new Set(own.report.results)] : own.report.results,
      );
    run.set(id, results);
  }
  // One at a time: a shape can have more results than a call takes arguments.
  for (const result of await results) context.report.results.push(result);
  return context;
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

// sh:qualifiedValueShape in place of the engine's, which works out the sibling shapes of a disjoint
// one again for each focus node, a walk over all property shapes of its parents: here once for each
// shape, as the engine finds them (SHACL 4.7.3). The rest is the engine's, as it runs with details:
// the count, the results of the value shape and of the siblings for each value, and the values and
// the siblings validated side by side (ADR 0006).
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
  const own = toNT(valueShape.ptr.term);
  let siblings: EngineShape[] | undefined;
  const siblingsOf = () =>
    (siblings ??= disjoint
      ? [
          ...new Set(
            shape.ptr
              .in([iri('property')])
              .out([iri('property')])
              .out([iri('qualifiedValueShape')])
              .terms.filter((term) => toNT(term) !== own)
              .map((term) => shape.validator.shape(shape.ptr.node([term]))),
          ),
        ]
      : []);
  const args = { qualifiedValueShape: valueShape.ptr.term, qualifiedValueShapesDisjoint: disjoint };
  return {
    property: async (context) => {
      const siblingShapes = siblingsOf();
      const resultsDeep: EngineResult[][] = [];
      const reportOf = async (of: EngineShape, value: NodePtr) =>
        (await of.validate(context.create({ child: true, focusNode: value, value }))).report;
      const counted = await Promise.all(
        [...context.values].map(async (value) => {
          const report = await reportOf(valueShape, value);
          resultsDeep.push(report.results);
          if (!report.conforms) return false;
          if (siblingShapes.length === 0) return true;
          const reports = await Promise.all(
            siblingShapes.map((sibling) => reportOf(sibling, value)),
          );
          resultsDeep.push(reports.flatMap((each) => each.results));
          return !reports.some((each) => each.conforms);
        }),
      );
      const number = counted.filter(Boolean).length;
      if (maxCount !== null)
        context.test(number <= maxCount, iri('QualifiedMaxCountConstraintComponent'), {
          args: { qualifiedMaxCount: maxCount, ...args },
          message: [
            factory.literal(
              'More than {$qualifiedMaxCount} values have shape {$qualifiedValueShape}',
            ),
          ],
          results: resultsDeep.flat(),
        });
      if (minCount !== null)
        context.test(number >= minCount, iri('QualifiedMinCountConstraintComponent'), {
          args: { qualifiedMinCount: minCount, ...args },
          message: [
            factory.literal(
              'Less than {$qualifiedMinCount} values have shape {$qualifiedValueShape}',
            ),
          ],
          results: resultsDeep.flat(),
        });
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
