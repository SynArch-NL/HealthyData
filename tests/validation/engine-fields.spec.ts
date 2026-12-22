import datasets from '@rdfjs/dataset';
import { Parser } from 'n3';
import { describe, expect, it } from 'vitest';

import { SHACL_NAMESPACE as SH } from '../../src/validation/shacl/shacl.constants';
import {
  type ConstraintContext,
  type DatasetCore,
  Edge,
  type EngineContext,
  type EngineReport,
  type EngineResult,
  type EngineShape,
  type EngineShapeValidator,
  type EngineValidator,
  engineStep,
  type Factory,
  factory,
  type GraphEdge,
  type GraphPath,
  identifyContexts,
  type MatchDataset,
  PathList,
  type PathStep,
  pointerAt,
  type Ptr,
  type Quad,
  type StepPtr,
  type Term,
  toNT,
  Validator,
  type ValuesContext,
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
  in: 'function',
  node: 'function',
  list: 'function',
  executeAll: 'function',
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
  validate: 'function',
} as const satisfies Record<keyof EngineValidator, Field>;
const SHAPE = {
  ptr: 'object',
  deactivated: 'boolean?',
  message: 'array',
  shapeValidator: 'object',
  validator: 'object',
  resolveTargets: 'function',
  validate: 'function',
} as const satisfies Record<keyof EngineShape, Field>;
const SHAPE_VALIDATOR = {
  validate: 'function',
} as const satisfies Record<keyof EngineShapeValidator, Field>;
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
  report: 'object',
  processed: 'object',
  create: 'function',
  id: 'function',
} as const satisfies Record<keyof EngineContext, Field>;
const REPORT = {
  results: 'array',
} as const satisfies Record<keyof EngineReport, Field>;
const CONSTRAINT_CONTEXT = {
  valueOrNode: 'object',
  test: 'function',
} as const satisfies Record<keyof ConstraintContext, Field>;
const VALUES_CONTEXT = {
  values: 'object',
  report: 'object',
  create: 'function',
  test: 'function',
} as const satisfies Record<keyof ValuesContext, Field>;

function kindOf(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  // A quad of RDF/JS has a termType too.
  if (value !== null && typeof value === 'object' && 'termType' in value)
    return value.termType === 'Quad' ? 'object' : 'term';
  return typeof value;
}

/** Checks the fields of `objects`, getters of their class included, against the table. */
function expectFields(name: string, objects: readonly object[], fields: Record<string, Field>) {
  expect(objects.length, `${name}: none to check`).toBeGreaterThan(0);
  for (const [field, kind] of Object.entries(fields)) {
    const values = objects.map((object) => {
      expect(field in object, `${name}.${field}`).toBe(true);
      return (object as Record<string, unknown>)[field];
    });
    const defined = values.filter((value) => value !== undefined && value !== null);
    if (kind.endsWith('?')) expect(defined.length, `${name}.${field} defined`).toBeGreaterThan(0);
    else expect(defined.length, `${name}.${field} defined`).toBe(values.length);
    for (const value of defined)
      expect(kindOf(value), `${name}.${field}`).toBe(kind.replace('?', ''));
  }
}

const EX = 'https://engine-fields.test/';
const SHAPES = `
  @prefix sh: <http://www.w3.org/ns/shacl#>. @prefix xsd: <http://www.w3.org/2001/XMLSchema#>.
  @prefix ex: <${EX}>.
  ex:S sh:targetNode ex:a; sh:node ex:N; sh:property ex:P.
  ex:N sh:class ex:C.
  ex:P sh:path ex:p; sh:minCount 3; sh:pattern "^z"; sh:in ( "x"@en ex:v ); sh:message "A message";
    sh:qualifiedValueShape ex:N; sh:qualifiedMinCount 1.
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
    const valuesContexts: ValuesContext[] = [];
    const compiled: EngineShape[] = [];
    const dataset = factory.dataset(quads(SHAPES));
    const validator = new Validator(dataset, {
      factory,
      details: true,
      // The worker replaces the engine's sh:pattern this way.
      validations: [
        [
          factory.namedNode(`${SH}pattern`),
          (shape) => {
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
        // And sh:qualifiedValueShape, a validation of the values together.
        [
          factory.namedNode(`${SH}qualifiedValueShape`),
          () => ({
            property: async (context) => {
              valuesContexts.push(context);
            },
          }),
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
    expectFields(
      'shape validator',
      shapes.map((shape) => shape.shapeValidator),
      SHAPE_VALIDATOR,
    );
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
    expectFields(
      'report',
      contexts.map((context) => context.report),
      REPORT,
    );
    expectFields('constraint context', constraintContexts, CONSTRAINT_CONTEXT);
    expectFields('values context', valuesContexts, VALUES_CONTEXT);
    expectFields(
      // A literal, which has all four.
      'literal',
      results.flatMap((result) =>
        result.value?.term.termType === 'Literal' ? [result.value.term] : [],
      ),
      TERM,
    );

    // What the worker's validation of a shape does with a context (worker/validate.ts): it tells the
    // runs of the validator apart by `processed`, and validates a shape into a report of its own.
    expect(new Set(contexts.map((context) => context.processed)).size).toBe(1);
    const child = contexts[0]!.create({ child: true });
    expect(child.report).not.toBe(contexts[0]!.report);
    expect(child.report.results).toEqual([]);
    expect(child.processed).toBe(contexts[0]!.processed);
    expect(child.id()).toBe(contexts[0]!.id());

    // What the worker's sh:qualifiedValueShape does with them (worker/validate.ts): find the parents
    // of a property shape and a shape for a pointer, and validate a shape at each value, in a context
    // of the value with a report of its own, whose results conform or not by their severity.
    const property = [...validator.shapes.values()].find((shape) => shape.ptr.value === `${EX}P`)!;
    expect(property.ptr.in([factory.namedNode(`${SH}property`)]).terms.map(toNT)).toEqual([
      `<${EX}S>`,
    ]);
    const node = property.validator.shape(property.ptr.node([factory.namedNode(`${EX}N`)]));
    expect(node.ptr.value).toBe(`${EX}N`);
    expect(property.validator.shape(property.ptr.node([factory.namedNode(`${EX}N`)]))).toBe(node);
    const values = [...valuesContexts[0]!.values];
    expect(values.map((value) => toNT(value.term)).sort()).toEqual([`"y"@en`, `<${EX}v>`]);
    const valueContext = valuesContexts[0]!.create({ focusNode: values[0]!, value: values[0]! });
    expect(valueContext.focusNode).toBe(values[0]);
    const own = valueContext.create({ child: true });
    expect(own.report.results).toEqual([]);
    await node.shapeValidator.validate(own);
    expect(
      own.report.results.map((result) => [result.constraintComponent.value, result.severity.value]),
    ).toEqual([[`${SH}ClassConstraintComponent`, `${SH}Violation`]]);
    // A test that fails adds its result at the end of the report, whose details the worker then
    // makes when they are read.
    const valuesContext = valuesContexts[0]!;
    const component = factory.namedNode(`${SH}QualifiedMinCountConstraintComponent`);
    valuesContext.test(false, component, { args: {}, message: [], results: [] });
    const failed = valuesContext.report.results.at(-1)!;
    expect(failed.constraintComponent).toBe(component);
    expect(Object.getOwnPropertyDescriptor(failed, 'results')).toMatchObject({
      configurable: true,
      value: [],
    });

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
