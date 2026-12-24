import datasets from '@rdfjs/dataset';
import { Parser } from 'n3';
import { describe, expect, it } from 'vitest';

import { SHACL_NAMESPACE as SH } from '../../src/validation/shacl/shacl.constants';
import {
  type CompiledConstraint,
  type ConstraintContext,
  compareTerms,
  type DatasetCore,
  type EachValueConstraint,
  Edge,
  type EngineContext,
  type EngineReport,
  type EngineResult,
  type EngineShape,
  type EngineValidator,
  engineStep,
  type Factory,
  factory,
  type FocusContext,
  type GraphEdge,
  type GraphPath,
  identifyContexts,
  type LogicalConstraint,
  type LogicalContext,
  type MatchDataset,
  type NodeOrValueContext,
  type NodePtr,
  PathList,
  type PathStep,
  pointerAt,
  type PropertyValuesContext,
  type Ptr,
  type Quad,
  type ReportContext,
  type ResultStore,
  type StepPtr,
  type Term,
  toNT,
  Validator,
  type VisitContext,
  type VisitedShape,
} from '../../src/validation/shacl/worker/engine';
import { contextId } from '../../src/validation/shacl/worker/report';

// The validation worker reads more of shacl-engine than its README documents: the shapes of the
// validator, the fields of a shape and of a result, the steps of a path, the pointers of grapoi, the
// context of a constraint. worker/engine.ts types them; this test checks each typed field on the
// engine's own objects, so that a version of the engine that drops or renames one fails here and
// not in a validation (#141). Each table lists every field of its interface: one added to the
// interface without a line here fails the type check.

type Kind = 'array' | 'boolean' | 'function' | 'number' | 'object' | 'string' | 'term';
/** The kind of a field; with `?`, it may be undefined or null, but must be set on one object at least. */
type Field = Kind | `${Kind}?`;

const TERM = {
  termType: 'string',
  value: 'string',
  language: 'string?',
  datatype: 'term?',
} as const satisfies Record<keyof Term, Field>;
const FACTORY = {
  namedNode: 'function',
  blankNode: 'function',
  literal: 'function',
  quad: 'function',
  dataset: 'function',
} as const satisfies Record<keyof Factory, Field>;
const DATASET = {
  _id: 'number',
  add: 'function',
} as const satisfies Record<keyof DatasetCore, Field>;
const PTR = {
  term: 'term?',
  terms: 'array',
  value: 'string?',
  out: 'function',
  node: 'function',
  list: 'function',
  executeAll: 'function',
  [Symbol.iterator]: 'function',
} as const satisfies Record<keyof Ptr, Field>;
const STEP = {
  predicates: 'array',
  quantifier: 'string',
  start: 'string',
  end: 'string',
} as const satisfies Record<keyof PathStep, Field>;
// What a step of a path reads of a pointer beyond the fields of PTR (worker/paths.ts).
const STEP_PTR = {
  ptrs: 'array',
  factory: 'object?',
} as const satisfies Record<Exclude<keyof StepPtr, keyof Ptr>, Field>;
const GRAPH_PATH = {
  term: 'term?',
  dataset: 'object',
  quads: 'function',
  extend: 'function',
} as const satisfies Record<keyof GraphPath, Field>;
const MATCH_DATASET = {
  match: 'function',
} as const satisfies Record<keyof MatchDataset, Field>;
const GRAPH_EDGE = {
  quad: 'object',
} as const satisfies Record<keyof GraphEdge, Field>;
const VALIDATOR = {
  shapes: 'object',
  shape: 'function',
  validate: 'function',
} as const satisfies Record<keyof EngineValidator, Field>;
const SHAPE = {
  ptr: 'object',
  deactivated: 'boolean?',
  message: 'array',
  validator: 'object',
  resolveTargets: 'function',
  validate: 'function',
} as const satisfies Record<keyof EngineShape, Field>;
const RESULT = {
  args: 'object',
  constraintComponent: 'term',
  focusNode: 'object',
  path: 'array?',
  results: 'array',
  severity: 'term',
  shape: 'object',
  message: 'array',
  value: 'object?',
} as const satisfies Record<keyof EngineResult, Field>;
const CONTEXT = {
  shape: 'object',
  focusNode: 'object',
  valuePaths: 'array?',
} as const satisfies Record<keyof EngineContext, Field>;
const CONSTRAINT_CONTEXT = {
  valueOrNode: 'object',
  test: 'function',
} as const satisfies Record<keyof ConstraintContext, Field>;
// What the worker's validation of a shape at each visit reads of a shape and of its context, and
// what the engine reads of the store that it gives the context (validateEachVisit, #102, #312).
const VISITED_SHAPE = {
  shapeValidator: 'object',
} as const satisfies Record<keyof VisitedShape, Field>;
const SHAPE_VALIDATOR = {
  validate: 'function',
} as const satisfies Record<keyof VisitedShape['shapeValidator'], Field>;
const VISIT_CONTEXT = {
  focusNode: 'object',
  report: 'object',
  results: 'object',
} as const satisfies Record<keyof VisitContext, Field>;
const RESULT_STORE = {
  has: 'function',
  get: 'function',
  set: 'function',
} as const satisfies Record<keyof ResultStore, Field>;

function kindOf(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  // A quad of RDF/JS has a termType too.
  if (value !== null && typeof value === 'object' && 'termType' in value)
    return value.termType === 'Quad' ? 'object' : 'term';
  return typeof value;
}

/** Checks the fields of `objects`, getters of their class included, against the table. */
function expectFields(
  name: string,
  objects: readonly object[],
  fields: Record<string | symbol, Field>,
) {
  expect(objects.length, `${name}: none to check`).toBeGreaterThan(0);
  // Symbols too: a pointer's iterator.
  for (const field of Reflect.ownKeys(fields)) {
    const kind = fields[field]!;
    const values = objects.map((object) => {
      expect(field in object, `${name}.${String(field)}`).toBe(true);
      return (object as Record<string | symbol, unknown>)[field];
    });
    const defined = values.filter((value) => value !== undefined && value !== null);
    const label = `${name}.${String(field)}`;
    if (kind.endsWith('?')) expect(defined.length, `${label} defined`).toBeGreaterThan(0);
    else expect(defined.length, `${label} defined`).toBe(values.length);
    for (const value of defined) expect(kindOf(value), label).toBe(kind.replace('?', ''));
  }
}

const EX = 'https://engine-fields.test/';
const SHAPES = `
  @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>.
  @prefix ex: <${EX}>.
  ex:S sh:targetNode ex:a; sh:node ex:N; sh:property ex:P.
  ex:N sh:class ex:C.
  ex:P sh:path ex:p; sh:minCount 3; sh:pattern "^z"; sh:in ( "x"@en ex:v ); sh:message "A message".
  ex:D sh:targetNode ex:a; sh:deactivated true; sh:class ex:C.
  ex:a ex:p "y"@en, ex:v.
`;

function quads(turtle: string): Quad[] {
  const term = (t: Term): Term =>
    t.termType === 'NamedNode'
      ? factory.namedNode(t.value)
      : t.termType === 'BlankNode'
        ? factory.blankNode(t.value)
        : factory.literal(t.value, t.language || term(t.datatype!));
  return new Parser()
    .parse(turtle)
    .map((q) => factory.quad(term(q.subject), term(q.predicate), term(q.object)));
}

describe('the objects of shacl-engine', () => {
  it('have the fields that the validation worker reads', async () => {
    const contexts: EngineContext[] = [];
    identifyContexts(function (this: EngineContext, options) {
      contexts.push(this);
      return contextId.call(this, options);
    });
    const constraintContexts: ConstraintContext[] = [];
    const compiled: EngineShape[] = [];
    const dataset = factory.dataset(quads(SHAPES));
    const validator = new Validator(dataset, {
      factory,
      details: true,
      // The worker replaces the engine's sh:pattern this way.
      validations: [
        [
          factory.namedNode(`${SH}pattern`),
          (shape): CompiledConstraint => {
            compiled.push(shape);
            return {
              generic: (context) => {
                constraintContexts.push(context);
                context.test(false, factory.namedNode(`${SH}PatternConstraintComponent`), {
                  args: {},
                  message: [factory.literal('Value does not match')],
                  value: context.valueOrNode,
                });
              },
            };
          },
        ],
      ],
    });
    const targetContext = { focusNode: new PathList({ dataset, factory }) };
    const shapes = [...validator.shapes.values()];
    const targets = await Promise.all(shapes.map((shape) => shape.resolveTargets(targetContext)));
    const { results } = await validator.validate({ dataset });
    const nested = results.flatMap((result) => result.results);

    expectFields('factory', [factory], FACTORY);
    // The package's own dataset: the worker's datasets are of a subclass that sets its _id.
    expectFields('dataset', [datasets.dataset(quads(SHAPES))], DATASET);
    expectFields('validator', [validator], VALIDATOR);
    expect(typeof validator.shapes.values).toBe('function');
    expectFields('shape', shapes, SHAPE);
    expect(
      Object.fromEntries(shapes.map((shape) => [shape.ptr.value, shape.deactivated ?? false])),
    ).toMatchObject({ [`${EX}S`]: false, [`${EX}D`]: true });
    expectFields('result', [...results, ...nested], RESULT);
    expectFields(
      'step',
      results.flatMap((result) => result.path ?? []),
      STEP,
    );
    expectFields(
      'pointer',
      [
        ...targets,
        ...results.map((result) => result.focusNode),
        ...results.flatMap((result) => (result.value ? [result.value] : [])),
      ],
      PTR,
    );
    expectFields(
      'shape pointer',
      shapes.map((shape) => shape.ptr),
      PTR,
    );
    const pointers = [...targets, ...results.map((result) => result.focusNode)] as StepPtr[];
    expectFields('step pointer', pointers, STEP_PTR);
    const paths = pointers.flatMap((pointer) => pointer.ptrs);
    expectFields('path', paths, GRAPH_PATH);
    expectFields(
      'dataset of a path',
      paths.map((path) => path.dataset),
      MATCH_DATASET,
    );
    expectFields('context', contexts, CONTEXT);
    expectFields('constraint context', constraintContexts, CONSTRAINT_CONTEXT);
    const visited = shapes as unknown as VisitedShape[];
    expectFields('visited shape', visited, VISITED_SHAPE);
    expectFields(
      'shape validator',
      visited.map((shape) => shape.shapeValidator),
      SHAPE_VALIDATOR,
    );
    const visitContexts = contexts as unknown as VisitContext[];
    expectFields('visit context', visitContexts, VISIT_CONTEXT);
    expectFields(
      'result store',
      visitContexts.map((context) => context.results),
      RESULT_STORE,
    );
    expectFields(
      // A literal, which has all four.
      'literal',
      results.flatMap((result) =>
        result.value?.term.termType === 'Literal' ? [result.value.term] : [],
      ),
      TERM,
    );

    // What the worker does with them: the targets, a path from the focus node, a list, a message.
    expect(targets.flatMap((target) => target.terms.map(toNT))).toContain(`<${EX}a>`);
    const minCount = results.find((r) =>
      r.constraintComponent.value.endsWith('MinCountConstraintComponent'),
    );
    expect(minCount!.focusNode.executeAll(minCount!.path!).terms.map(toNT).sort()).toEqual([
      `"y"@en`,
      `<${EX}v>`,
    ]);
    const list = compiled[0]!.ptr.out([factory.namedNode(`${SH}in`)]).list();
    expect([...list!].map((item) => toNT(item.term!))).toEqual([`"x"@en`, `<${EX}v>`]);
    expect(minCount!.message.map((message) => message.value)).toEqual(['A message']);
    expect(nested.map((result) => result.constraintComponent.value)).toContain(
      `${SH}ClassConstraintComponent`,
    );

    // What a step of a path does with them (worker/paths.ts): match the quads of a node, extend a
    // path with an edge of grapoi, and make a pointer that keeps the factory and the dataset.
    const focus = minCount!.focusNode as StepPtr;
    const [path] = focus.ptrs;
    const matched = [...path!.dataset.match(path!.term, factory.namedNode(`${EX}p`), null, null)];
    expect(matched.map((each) => toNT(each.object)).sort()).toEqual([`"y"@en`, `<${EX}v>`]);
    const quad = matched[0];
    const edge = new Edge({ dataset: path!.dataset, start: 'subject', end: 'object', quad: quad! });
    expectFields('edge', [edge], GRAPH_EDGE);
    const extended = path!.extend(edge);
    expect(toNT(extended.term!)).toBe(toNT(quad!.object));
    expect([...extended.quads()]).toEqual([...path!.quads(), quad]);
    const pointer = pointerAt(focus, [extended]);
    expect(pointer.factory).toBe(focus.factory);
    expect(pointer.terms.map(toNT)).toEqual([toNT(quad!.object)]);
    expect((pointer.node([quad!.object]) as StepPtr).ptrs[0]!.dataset).toBe(path!.dataset);
    const step = engineStep.call(focus, { ...minCount!.path![0]! });
    expect(step.terms.map(toNT).sort()).toEqual([`"y"@en`, `<${EX}v>`]);
  });
});

// The contexts of the constraints that the worker runs for each value of sh:hasValue, sh:equals,
// sh:disjoint, sh:lessThan and sh:lessThanOrEquals (#78), as the engine gives them to the three ways
// in of a validation of its registry, and the engine's comparison of two terms.
const FOCUS_CONTEXT = {
  focusNode: 'object',
  test: 'function',
} as const satisfies Record<keyof FocusContext, Field>;
const NODE_OR_VALUE_CONTEXT = {
  ...FOCUS_CONTEXT,
  valueOrNode: 'object',
} as const satisfies Record<keyof NodeOrValueContext, Field>;
const PROPERTY_VALUES_CONTEXT = {
  ...FOCUS_CONTEXT,
  values: 'object',
} as const satisfies Record<keyof PropertyValuesContext, Field>;

describe('the contexts of the constraints that the worker runs for each value', () => {
  it('have the fields that the validation worker reads', async () => {
    const node: NodeOrValueContext[] = [];
    const property: PropertyValuesContext[] = [];
    const generic: NodeOrValueContext[] = [];
    const dataset = factory.dataset(
      quads(`
        @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix ex: <${EX}>.
        ex:N sh:targetNode ex:a; sh:hasValue ex:a.
        ex:S sh:targetNode ex:a; sh:property ex:P. ex:P sh:path ex:p; sh:hasValue ex:v.
        ex:a ex:p ex:v.
      `),
    );
    const validator = new Validator(dataset, {
      factory,
      details: true,
      validations: [
        [
          factory.namedNode(`${SH}hasValue`),
          (): EachValueConstraint => ({
            node: (context) => node.push(context),
            property: (context) => property.push(context),
            generic: (context) => generic.push(context),
          }),
        ],
      ],
    });
    await validator.validate({ dataset });

    expectFields('node context', node, NODE_OR_VALUE_CONTEXT);
    expectFields('generic context', generic, NODE_OR_VALUE_CONTEXT);
    expectFields('property context', property, PROPERTY_VALUES_CONTEXT);
    const contexts = [...node, ...generic, ...property];
    expectFields(
      'focus node',
      contexts.map((context) => context.focusNode),
      PTR,
    );
    expectFields(
      'dataset of a focus node',
      contexts.map((context) => context.focusNode.dataset),
      MATCH_DATASET,
    );
    expectFields(
      'values',
      property.map((context) => context.values),
      PTR,
    );

    // What the worker does with them: the values one at a time, the triples of the focus node, and
    // the order of two literals.
    expect([...property[0]!.values].map((value) => toNT(value.term))).toEqual([`<${EX}v>`]);
    const { focusNode } = property[0]!;
    const triples = focusNode.dataset.match(
      focusNode.term,
      factory.namedNode(`${EX}p`),
      null,
      null,
    );
    expect([...triples].map((triple) => toNT(triple.object))).toEqual([`<${EX}v>`]);
    const integer = (value: string) =>
      factory.literal(value, factory.namedNode('http://www.w3.org/2001/XMLSchema#integer'));
    expect(compareTerms(integer('1'), integer('2'))).toBeLessThan(0);
    expect(compareTerms(integer('2'), integer('2'))).toBe(0);
    expect(compareTerms(factory.namedNode(`${EX}a`), integer('2'))).toBeNull();
  });
});

// The context of the constraints that the worker runs for each list of sh:and, sh:or and sh:xone
// (#301), as the engine gives it to a validation of its registry, the validation of a shape of a
// list in a child context, and the report that it gives back.
const LOGICAL_CONTEXT = {
  valueOrNode: 'object',
  create: 'function',
  test: 'function',
} as const satisfies Record<keyof LogicalContext, Field>;
const REPORT_CONTEXT = {
  report: 'object',
} as const satisfies Record<keyof ReportContext, Field>;
const REPORT = {
  conforms: 'boolean',
  results: 'array',
} as const satisfies Record<keyof EngineReport, Field>;

describe('the context of the constraints that the worker runs for each list', () => {
  it('has the fields that the validation worker reads', async () => {
    const contexts: LogicalContext[] = [];
    const lists: NodePtr[] = [];
    const members: EngineShape[] = [];
    const reports: ReportContext[] = [];
    const dataset = factory.dataset(
      quads(`
        @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix ex: <${EX}>.
        ex:N sh:targetNode ex:a; sh:or ( ex:M ex:K ), ( ex:K ).
        ex:S sh:targetNode ex:a; sh:property ex:P. ex:P sh:path ex:p; sh:or ( ex:M ).
        ex:M sh:class ex:C. ex:K sh:nodeKind sh:IRI.
        ex:a ex:p ex:v.
      `),
    );
    const validator = new Validator(dataset, {
      factory,
      details: true,
      validations: [
        [
          factory.namedNode(`${SH}or`),
          (shape): LogicalConstraint => {
            const each = [...shape.ptr.out([factory.namedNode(`${SH}or`)])];
            lists.push(...each);
            const shapes = each.flatMap((list) =>
              [...list.list()!].map((member) => shape.validator.shape(member)),
            );
            members.push(...shapes);
            return {
              generic: async (context) => {
                contexts.push(context);
                for (const member of shapes)
                  reports.push(
                    await member.validate(
                      context.create({ child: true, focusNode: context.valueOrNode }),
                    ),
                  );
              },
            };
          },
        ],
      ],
    });
    await validator.validate({ dataset });

    expectFields('logical context', contexts, LOGICAL_CONTEXT);
    expectFields('list', lists, PTR);
    expectFields('shape of a list', members, { ptr: SHAPE.ptr, validate: SHAPE.validate });
    expectFields('report context', reports, REPORT_CONTEXT);
    expectFields(
      'report',
      reports.map((context) => context.report),
      REPORT,
    );

    // What the worker does with them: a pointer for each list of a shape, the shapes of its
    // members, which are the validator's own, and a report of their own for each, whose results
    // the logical result holds.
    expect(lists.map((list) => list.terms.length)).toEqual([1, 1, 1]);
    expect(members.map((member) => member.ptr.value).sort()).toEqual(
      [`${EX}K`, `${EX}K`, `${EX}M`, `${EX}M`].sort(),
    );
    expect(members.every((member) => [...validator.shapes.values()].includes(member))).toBe(true);
    expect(contexts.map((context) => toNT(context.valueOrNode.term)).sort()).toEqual(
      [`<${EX}a>`, `<${EX}v>`].sort(),
    );
    const conforms = reports.map((context) => context.report.conforms);
    expect(conforms).toContain(true);
    expect(conforms).toContain(false);
    expect(
      reports.flatMap((context) =>
        context.report.results.map((result) => result.constraintComponent.value),
      ),
    ).toContain(`${SH}ClassConstraintComponent`);
    expect(new Set(reports.map((context) => context.report)).size).toBe(reports.length);
  });
});
