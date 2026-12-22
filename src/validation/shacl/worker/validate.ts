import type { CoreTerm, CoreTriple } from '../core-dataset';
import { SHACL_NAMESPACE as SH, XSD_STRING } from '../shacl.constants';
import {
  type CompiledConstraint,
  type ConstraintContext,
  type EngineContext,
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
  type ValidatorOptions,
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
  runResults,
  setDetails,
  settle,
  sha256,
  share,
  type Validation,
} from './report';
import { checkShapes, InvalidShapesGraph, refuseTakeover, shapeStructure } from './shapes';

// A validation in the worker (ADR 0012): the shapes are checked, compiled once for as long as they
// stay the same, and the data validated against them, all of it or the focus nodes of an
// incremental validation.

identifyContexts(contextId);
replaceStep(takeStep);
replaceShapeValidation(validateShape);

// The validations of the shapes in a run of the validator, by the text that tells them apart. A run
// is one `validate` of the engine, which keeps one `processed` for it.
const runs = new WeakMap<object, Map<string, Promise<Validation>>>();

/**
 * Validates a shape at the focus node of a context once in a run of the validator, as the engine
 * does, and gives every context that reaches it again all of its results (#102, #76). The engine
 * remembers each pair of a shape and a focus node, with the paths of the value (`contextId` in
 * report.ts). It replayed only the results of the shape's own constraints, not those of its nested
 * property shapes, so a shape that had failed only through those conformed the second time. Here
 * a validation gets a report of its own, which every context that reaches the shape again shares,
 * also while it runs: the members of `sh:and`, `sh:or` and `sh:xone` and the qualified values are
 * validated side by side. Waiting for it never waits for itself: no shape reaches itself, as
 * checkShapes refuses a recursive shape.
 *
 * A context gets the results by reference, not as copies (`share` in report.ts), so what each
 * context that reaches a shape adds does not grow with the shape's results. Where nested property
 * shapes reach one shape along several routes, the report has each distinct result once.
 */
async function validateShape(this: EngineShape, context: EngineContext): Promise<EngineContext> {
  share(context.report, await validationOf(this, context));
  return context;
}

/** The validation of `shape` at the focus node of `context`, made once in a run. */
function validationOf(shape: EngineShape, context: EngineContext): Promise<Validation> {
  let run = runs.get(context.processed);
  if (!run) runs.set(context.processed, (run = new Map()));
  const id = context.id({ shape });
  let validation = run.get(id);
  if (!validation) {
    const own = context.create({ child: true });
    validation = shape.shapeValidator.validate(own).then(() => settle(own.report));
    run.set(id, validation);
  }
  return validation;
}

// The constraints that validate a value against shapes, in place of the engine's, with the same
// results: sh:node, sh:not, sh:and, sh:or, sh:xone and sh:qualifiedValueShape. The engine's
// constraints copy the results of those shapes into the details of their results, also where their
// test passes, for each context, and a qualified count for each focus node, though the value shape
// is validated once at a value. Here a result holds the validations as its details (setDetails in
// report.ts), and only a test that fails gives a result.

// The shapes that a parameter of `shape` names, or the members of its lists, in their order.
function shapesOf(shape: EngineShape, name: string, lists = false): EngineShape[] {
  const shapes: EngineShape[] = [];
  const at = (term: Term) => shape.validator.shape(shape.ptr.node([term]));
  for (const object of shape.ptr.out([factory.namedNode(SH + name)]).terms)
    if (!lists) shapes.push(at(object));
    // One member at a time, as for sh:in: each of grapoi's items holds the path to it.
    else for (const item of shape.ptr.node([object]).list()!) shapes.push(at(item.term!));
  return shapes;
}

// The validation of `shape` at the value or focus node of a constraint's context, as the engine's
// constraints validate one, but without the paths by which the context reached it: the results of
// the shape at a node do not depend on them, so every context that validates the shape there shares
// one validation in a run. The engine's results keep those paths only for what a report covers,
// which HD does not read.
const atValue = (shape: EngineShape, context: ConstraintContext) =>
  validationOf(shape, context.create({ focusNode: context.valueOrNode, valuePaths: [] }));

// A test of a constraint, whose result, when it fails, has the distinct results of `validations`
// as its details.
function test(
  context: ConstraintContext,
  success: boolean,
  component: string,
  result: Parameters<ConstraintContext['test']>[2],
  validations: readonly Validation[],
): void {
  context.test(success, factory.namedNode(SH + component), result);
  if (!success) setDetails(context.report.results.at(-1)!, validations);
}

function compileNode(shape: EngineShape): CompiledConstraint {
  const nodes = shapesOf(shape, 'node');
  return {
    generic: async (context) => {
      for (const node of nodes) {
        const validation = await atValue(node, context);
        test(
          context,
          validation.conforms,
          'NodeConstraintComponent',
          {
            args: { node: node.ptr.term },
            message: [factory.literal('Value does not have shape {$node}')],
            value: context.valueOrNode,
          },
          [validation],
        );
      }
    },
  };
}

function compileNot(shape: EngineShape): CompiledConstraint {
  const nots = shapesOf(shape, 'not');
  return {
    generic: async (context) => {
      for (const not of nots) {
        const validation = await atValue(not, context);
        test(
          context,
          !validation.conforms,
          'NotConstraintComponent',
          {
            args: { not: not.ptr.term },
            message: [factory.literal('Value does have shape {$not}')],
            value: context.valueOrNode,
          },
          [validation],
        );
      }
    },
  };
}

// sh:and, sh:or and sh:xone: the members are validated side by side, as the engine does, and pass
// by the number that conform.
function logical(
  name: string,
  component: string,
  passes: (conforming: number, members: number) => boolean,
) {
  return (shape: EngineShape): CompiledConstraint => {
    const members = shapesOf(shape, name, true);
    return {
      generic: async (context) => {
        const validations = await Promise.all(members.map((member) => atValue(member, context)));
        const conforming = validations.filter((validation) => validation.conforms).length;
        test(
          context,
          passes(conforming, validations.length),
          component,
          { value: context.valueOrNode },
          validations,
        );
      },
    };
  };
}
const compileAnd = logical('and', 'AndConstraintComponent', (yes, all) => yes === all);
const compileOr = logical('or', 'OrConstraintComponent', (yes) => yes > 0);
const compileXone = logical('xone', 'XoneConstraintComponent', (yes) => yes === 1);

// sh:qualifiedValueShape: the number of values that conform to the value shape, each validated as
// the engine validates it, side by side. sh:qualifiedValueShapesDisjoint true is refused before it
// (ADR 0004), so the count has no sibling shapes. A count that fails has the results of the value
// shape at each value, in the order of the values, as its details.
function compileQualifiedValueShape(shape: EngineShape): CompiledConstraint {
  const parameter = (name: string) => shape.ptr.out([factory.namedNode(SH + name)]).term;
  const count = (name: string) => {
    const term = parameter(name);
    return term ? parseInt(term.value) : null;
  };
  const [valueShape] = shapesOf(shape, 'qualifiedValueShape');
  const maxCount = count('qualifiedMaxCount'),
    minCount = count('qualifiedMinCount');
  const args = { qualifiedValueShape: valueShape!.ptr.term, qualifiedValueShapesDisjoint: false };
  return {
    property: async (context) => {
      const validations = await Promise.all(
        Array.from(context.values, (value) =>
          validationOf(valueShape!, context.create({ focusNode: value, value, valuePaths: [] })),
        ),
      );
      const number = validations.filter((validation) => validation.conforms).length;
      if (maxCount !== null)
        test(
          context,
          number <= maxCount,
          'QualifiedMaxCountConstraintComponent',
          {
            args: { qualifiedMaxCount: maxCount, ...args },
            message: [
              factory.literal(
                'More than {$qualifiedMaxCount} values have shape {$qualifiedValueShape}',
              ),
            ],
          },
          validations,
        );
      if (minCount !== null)
        test(
          context,
          number >= minCount,
          'QualifiedMinCountConstraintComponent',
          {
            args: { qualifiedMinCount: minCount, ...args },
            message: [
              factory.literal(
                'Less than {$qualifiedMinCount} values have shape {$qualifiedValueShape}',
              ),
            ],
          },
          validations,
        );
    },
  };
}

/** The worker's constraints in place of the engine's, by the parameter of each. */
export const WORKER_CONSTRAINTS: ValidatorOptions['validations'] = [
  [factory.namedNode(SH + 'pattern'), compilePattern],
  [factory.namedNode(SH + 'in'), compileIn],
  [factory.namedNode(SH + 'languageIn'), compileLanguageIn],
  [factory.namedNode(SH + 'node'), compileNode],
  [factory.namedNode(SH + 'not'), compileNot],
  [factory.namedNode(SH + 'and'), compileAnd],
  [factory.namedNode(SH + 'or'), compileOr],
  [factory.namedNode(SH + 'xone'), compileXone],
  [factory.namedNode(SH + 'qualifiedValueShape'), compileQualifiedValueShape],
];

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
        validations: WORKER_CONSTRAINTS,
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
    // The results of the runs, one for all shapes or one for each shape, each taken when it ends,
    // so that a run keeps only what the report reads. For one subject (the resolved route), the
    // report and its verdicts are those of that subject.
    const results = runResults(subject);
    for (const shape of [...validator.shapes.values()]) {
      const targets = (await shape.resolveTargets(targetContext)).terms.filter(counts);
      if (shape.deactivated || targets.length === 0) continue;
      appliedShapeIds.push(nameOf(shape.ptr.term));
      if (focusSet)
        results.add(await validator.validate({ dataset: data, terms: targets }, [shape.ptr]));
    }
    if (!focusSet) results.add(await validator.validate({ dataset: data }));
    const { violations, others } = results.lists();
    // Violations first: the report keeps what blocks a write when it has to leave results out.
    const budget = budgetOf(maxResults);
    const errors = keep(violations, budget);
    const warnings = keep(others, budget);
    const shapeSubjects = new Set(shapes.quads.map((q) => q.subject.value));
    send({
      result: {
        valid: violations.length === 0,
        conforms: violations.length === 0 && others.length === 0,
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
