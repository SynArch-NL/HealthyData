import { Parser, type Term as N3Term } from 'n3';
import { afterAll, describe, expect, it } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import type { ShapeValidationError } from '../../src/validation/shacl/validation.types';
import {
  type EngineResult,
  factory,
  type Quad,
  type Term,
  toNT,
  Validator,
} from '../../src/validation/shacl/worker/engine';
import { EACH_VALUE_CONSTRAINTS } from '../../src/validation/shacl/worker/validate';
import { testConfig } from '../test-config.helper';

// HD evaluates each value of sh:hasValue, sh:equals, sh:disjoint, sh:lessThan and sh:lessThanOrEquals
// itself (#78). shacl-engine reads one value of each: with two, it fails on sh:hasValue and compares
// the others with the values of every predicate of the focus node. In SHACL Core each value is a
// constraint of its own (§2.1.1). So with one value HD's checks give the engine's results, and with
// two the results of the same shape split into two shapes with one value each, apart from the shape.

const EX = 'https://each-value.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <${SH}>. `;

type Variant = 'neither' | 'one' | 'both';

/**
 * A parameter on a node or a property shape with two values, and data in which neither value, one
 * or both are violated. The focus nodes have the class ex:A; a property shape's path is ex:p.
 */
interface Case {
  readonly name: 'hasValue' | 'equals' | 'disjoint' | 'lessThan' | 'lessThanOrEquals';
  readonly kind: 'node' | 'property';
  readonly values: readonly [string, string];
  readonly data: Partial<Record<Variant, string>>;
}

const CASES: readonly Case[] = [
  {
    // A node is one term, so it cannot be both values.
    name: 'hasValue',
    kind: 'node',
    values: ['ex:a', 'ex:b'],
    data: { one: 'ex:a a ex:A.', both: 'ex:c a ex:A.' },
  },
  {
    name: 'hasValue',
    kind: 'property',
    values: ['ex:a', 'ex:b'],
    data: {
      neither: 'ex:n a ex:A; ex:p ex:a, ex:b.',
      one: 'ex:n a ex:A; ex:p ex:a, ex:c.',
      both: 'ex:n a ex:A; ex:p ex:c.',
    },
  },
  {
    // Literals of the same lexical form with another datatype or a language are other terms.
    name: 'hasValue',
    kind: 'property',
    values: ['1', '"1"@en'],
    data: {
      neither: 'ex:n a ex:A; ex:p 1, "1"@en.',
      one: 'ex:n a ex:A; ex:p 1, "1"@nl.',
      both: 'ex:n a ex:A; ex:p "1".',
    },
  },
  {
    name: 'equals',
    kind: 'node',
    values: ['ex:q', 'ex:r'],
    data: {
      neither: 'ex:n a ex:A; ex:q ex:n; ex:r ex:n.',
      one: 'ex:n a ex:A; ex:q ex:n; ex:r ex:n, ex:m.',
      both: 'ex:n a ex:A; ex:q ex:m.',
    },
  },
  {
    name: 'equals',
    kind: 'property',
    values: ['ex:q', 'ex:r'],
    data: {
      neither: 'ex:n a ex:A; ex:p ex:a, ex:b; ex:q ex:a, ex:b; ex:r ex:b, ex:a.',
      one: 'ex:n a ex:A; ex:p ex:a, ex:b; ex:q ex:a, ex:b; ex:r ex:a, ex:c.',
      both: 'ex:n a ex:A; ex:p ex:a; ex:q ex:b; ex:r ex:c.',
    },
  },
  {
    name: 'disjoint',
    kind: 'node',
    values: ['ex:q', 'ex:r'],
    data: {
      neither: 'ex:n a ex:A; ex:q ex:m; ex:r ex:m; ex:s ex:n.',
      one: 'ex:n a ex:A; ex:q ex:n; ex:r ex:m.',
      both: 'ex:n a ex:A; ex:q ex:n; ex:r ex:n.',
    },
  },
  {
    name: 'disjoint',
    kind: 'property',
    values: ['ex:q', 'ex:r'],
    data: {
      neither: 'ex:n a ex:A; ex:p ex:a, ex:b; ex:q ex:c; ex:r ex:d.',
      one: 'ex:n a ex:A; ex:p ex:a, ex:b; ex:q ex:b; ex:r ex:d.',
      both: 'ex:n a ex:A; ex:p ex:a, ex:b; ex:q ex:a; ex:r ex:a, ex:b.',
    },
  },
  {
    name: 'lessThan',
    kind: 'property',
    values: ['ex:q', 'ex:r'],
    data: {
      neither: 'ex:n a ex:A; ex:p 1, 2; ex:q 3; ex:r 4, 5.',
      one: 'ex:n a ex:A; ex:p 1, 2; ex:q 3; ex:r 2.',
      both: 'ex:n a ex:A; ex:p 3; ex:q 2; ex:r 1, "x".',
    },
  },
  {
    name: 'lessThanOrEquals',
    kind: 'property',
    values: ['ex:q', 'ex:r'],
    data: {
      neither: 'ex:n a ex:A; ex:p 1, 2; ex:q 2; ex:r 2, 3.',
      one: 'ex:n a ex:A; ex:p 1, 2; ex:q 2; ex:r 1.',
      both: 'ex:n a ex:A; ex:p 3; ex:q 2; ex:r 1.',
    },
  },
];

/** The shapes of a case with `values`: one shape, or with `split` one shape for each value. */
function shapesOf({ name, kind }: Case, values: readonly string[], split = false): string {
  return (split ? values.map((value) => [value]) : [values])
    .map((group, i) =>
      kind === 'node'
        ? `ex:S${i} a sh:NodeShape; sh:targetClass ex:A; sh:${name} ${group.join(', ')}. `
        : `ex:S${i} a sh:NodeShape; sh:targetClass ex:A; sh:property ex:P${i}. ` +
          `ex:P${i} sh:path ex:p; sh:${name} ${group.join(', ')}. `,
    )
    .join('');
}

/** The parameter of a case, with its values. */
const titleOf = ({ name, values }: Case) => `sh:${name} ${values.join(', ')}`;

/** Each case with each variant of its data. */
const VARIANTS = CASES.flatMap((each) =>
  (['neither', 'one', 'both'] as const).flatMap((variant) =>
    each.data[variant] === undefined
      ? []
      : [[titleOf(each), each.kind, variant, each, each.data[variant]] as const],
  ),
);

/** Turtle as quads of the worker's factory. */
function quads(turtle: string): Quad[] {
  const term = (t: N3Term): Term =>
    t.termType === 'Literal'
      ? factory.literal(t.value, t.language || factory.namedNode(t.datatype.value))
      : factory.namedNode(t.value);
  return new Parser()
    .parse(prefixes + turtle)
    .map((q) => factory.quad(term(q.subject), term(q.predicate), term(q.object)));
}

/** The results of the engine, with HD's checks of the five parameters in place of its own when `own`. */
async function engineResults(turtle: string, own: boolean): Promise<readonly EngineResult[]> {
  const dataset = factory.dataset(quads(turtle));
  const validations = own ? EACH_VALUE_CONSTRAINTS : [];
  return (
    await new Validator(dataset, { factory, details: true, validations }).validate({ dataset })
  ).results;
}

const nt = (term: Term | null | undefined) => (term ? toNT(term) : null);
/** Every field of a result that a report or a message can show, and with `shape` its shape. */
const fieldsOf = (result: EngineResult, shape = true) => ({
  ...(shape ? { shape: nt(result.shape.ptr.term) } : {}),
  focusNode: nt(result.focusNode.term),
  constraintComponent: result.constraintComponent.value,
  severity: result.severity.value,
  path: result.path?.map((step) => ({ ...step, predicates: step.predicates.map(nt) })) ?? null,
  value: nt(result.value?.term),
  args: Object.fromEntries(
    Object.entries(result.args).map(([key, arg]) => [
      key,
      (arg as Term | undefined)?.termType ? nt(arg as Term) : arg,
    ]),
  ),
  message: result.message.map((message) => message.value),
  details: result.results.length,
});
const sorted = <T>(items: readonly T[]) => items.map((item) => JSON.stringify(item)).sort();

describe('the checks that HD runs for each value of a parameter', () => {
  it.each(CASES.map((each) => [titleOf(each), each.kind, each] as const))(
    "give the engine's results, in its order, for one value of %s on a %s shape",
    async (_name, _kind, each) => {
      let results = 0;
      for (const value of each.values)
        for (const data of Object.values(each.data)) {
          const turtle = shapesOf(each, [value]) + data;
          const engine = (await engineResults(turtle, false)).map((r) => fieldsOf(r));
          expect((await engineResults(turtle, true)).map((r) => fieldsOf(r))).toEqual(engine);
          results += engine.length;
        }
      expect(results).toBeGreaterThan(0);
    },
  );

  // The oracle: the engine's own checks, on the shape split into two shapes with one value each.
  it.each(VARIANTS)(
    'give for two values of %s on a %s shape, with %s violated, the results of two shapes with one value each',
    async (_name, _kind, variant, each, data) => {
      const split = await engineResults(shapesOf(each, each.values, true) + data, false);
      const shapes = new Set(split.map((r) => nt(r.shape.ptr.term)));
      expect(shapes.size).toBe({ neither: 0, one: 1, both: 2 }[variant]);
      const ours = await engineResults(shapesOf(each, each.values) + data, true);
      expect(sorted(ours.map((r) => fieldsOf(r, false)))).toEqual(
        sorted(split.map((r) => fieldsOf(r, false))),
      );
    },
  );

  // Terms that differ only in their datatype or language are different values (review of #308).
  it.each([
    ['a datatype', 'ex:p 1; ex:q "1"'],
    ['a language', 'ex:p "a"@en; ex:q "a"'],
  ])(
    "give the engine's results for sh:equals on a property shape with values that differ in %s",
    async (_difference, data) => {
      const turtle = `ex:S sh:targetClass ex:A; sh:property ex:P. ex:P sh:path ex:p; sh:equals ex:q.
        ex:n a ex:A; ${data}.`;
      const engine = (await engineResults(turtle, false)).map((r) => fieldsOf(r));
      expect(engine).toHaveLength(2);
      expect((await engineResults(turtle, true)).map((r) => fieldsOf(r))).toEqual(engine);
    },
  );

  // So that an update of the engine that evaluates each value shows: HD's checks can then go.
  it.each(CASES.map((each) => [titleOf(each), each.kind, each] as const))(
    'are needed: shacl-engine itself reads one value of %s on a %s shape',
    async (_name, _kind, each) => {
      const data = each.data.both!;
      const split = await engineResults(shapesOf(each, each.values, true) + data, false);
      const theirs = await engineResults(shapesOf(each, each.values) + data, false).then(
        (results) => sorted(results.map((r) => fieldsOf(r, false))),
        (error: unknown) => error,
      );
      expect(theirs).not.toEqual(sorted(split.map((r) => fieldsOf(r, false))));
    },
  );
});

describe('two values of a parameter that HD checks for each value, in a validation', () => {
  const service = new CoreValidationService(
    {} as CoreDatasetRepository,
    {} as DatabaseService,
    testConfig(),
  );
  afterAll(() => service.onModuleDestroy());

  /** Turtle as HD stores it. */
  function triples(turtle: string): CoreTriple[] {
    const term = (t: N3Term) =>
      t.termType === 'Literal'
        ? {
            type: 'literal' as const,
            value: t.value,
            ...(t.language ? { language: t.language } : { datatype: t.datatype.value }),
          }
        : { type: 'iri' as const, value: t.value };
    return new Parser().parse(prefixes + turtle).map((q, index) => ({
      id: String(index + 1),
      subject: term(q.subject),
      predicate: term(q.predicate),
      object: term(q.object),
    }));
  }
  // A report result without the shape, which differs between one shape and two.
  const withoutShape = ({ shapeId: _id, sourceShape: _shape, ...rest }: ShapeValidationError) =>
    rest;

  it.each(VARIANTS)(
    'are judged for %s on a %s shape, with %s violated, as two shapes with one value each',
    async (_name, _kind, variant, each, data) => {
      const split = await service.validate(triples(shapesOf(each, each.values, true) + data));
      expect(new Set(split.errors.map((error) => error.sourceShape)).size).toBe(
        { neither: 0, one: 1, both: 2 }[variant],
      );
      const ours = await service.validate(triples(shapesOf(each, each.values) + data));
      expect(ours.valid).toBe(split.valid);
      expect(sorted(ours.errors.map(withoutShape))).toEqual(sorted(split.errors.map(withoutShape)));
    },
  );
  // The engine runs the branches of sh:or and sh:xone at the same time, and replayed the results of
  // a shape that two branches share until the worker validated each visit (#102). A check of HD's
  // own that added an entry the engine's check does not have let one branch take those results
  // before the shared shape had them: the branch then conformed, and an invalid node passed sh:or
  // (review of #308).
  const SHARED = [
    ['disjoint', 'node', 'sh:disjoint ex:q', 'ex:q ex:n'],
    ['hasValue', 'node', 'sh:hasValue ex:other', ''],
    ['equals', 'node', 'sh:equals ex:q', 'ex:q ex:m'],
    ['lessThan', 'property', 'sh:path ex:p; sh:lessThan ex:q', 'ex:p 5; ex:q 3'],
    ['lessThanOrEquals', 'property', 'sh:path ex:p; sh:lessThanOrEquals ex:q', 'ex:p 5; ex:q 3'],
  ] as const;
  it.each(
    SHARED.flatMap(([name, kind, parameter, data]) =>
      (['or', 'xone'] as const).map((logical) => [logical, name, kind, parameter, data] as const),
    ),
  )(
    'reports sh:%s over two branches that share a shape with one value of sh:%s on a %s shape',
    async (logical, _name, kind, parameter, data) => {
      const link = kind === 'node' ? 'sh:node' : 'sh:property';
      const shapes = `ex:S sh:targetClass ex:A; sh:${logical} (ex:B1 ex:B2).
        ex:B1 ${link} ex:X. ex:B2 ${link} ex:X. ex:X ${parameter}.`;
      const report = await service.validate(
        triples(`${shapes} ex:n a ex:A${data ? `; ${data}` : ''}.`),
      );
      expect(report.valid).toBe(false);
      expect(report.errors.map((error) => error.code)).toEqual([
        logical === 'or' ? 'OrViolation' : 'XoneViolation',
      ]);
    },
  );
});
