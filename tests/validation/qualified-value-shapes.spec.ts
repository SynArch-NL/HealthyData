import { Parser, type Term as N3Term } from 'n3';
import Context from 'shacl-engine/lib/Context.js';
import { compileQualifiedShape } from 'shacl-engine/lib/validations/shape.js';
import { describe, expect, it, vi } from 'vitest';

import type { CoreTriple } from '../../src/validation/shacl/core-dataset';
import {
  type CompiledConstraint,
  type Dataset,
  type EngineContext,
  type EngineResult,
  type EngineShape,
  type EngineShapeValidator,
  type EngineValidator,
  factory,
  PathList,
  type Ptr,
  type Quad,
  type Term,
  toNT,
  Validator,
} from '../../src/validation/shacl/worker/engine';
import type { WorkerResponse } from '../../src/validation/shacl/worker/protocol';
import {
  beginReport,
  budgetOf,
  endReport,
  keep,
  REPORT_MAX_CHARACTERS,
  setDetailParts,
} from '../../src/validation/shacl/worker/report';
import { checkShapes } from '../../src/validation/shacl/worker/shapes';
import { compileQualifiedValueShape, validate } from '../../src/validation/shacl/worker/validate';

// The worker's sh:qualifiedValueShape finds the qualified value shapes of each parent of a disjoint
// qualified value shape once, where the engine's finds the sibling shapes again at each focus node,
// and validates a value once in a run against each of them (ADR 0006). Both give the same results,
// in the same order, with the same details, which the report sorts: the worker's details of a count
// come in the order of its values, the engine's in the order in which their validations end.

const EX = 'https://qualified.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <${SH}>. `;

/** Turtle as the engine's quads. */
function quads(turtle: string): Quad[] {
  const term = (t: N3Term): Term =>
    t.termType === 'Literal'
      ? factory.literal(t.value, t.language || term(t.datatype))
      : t.termType === 'BlankNode'
        ? factory.blankNode(t.value)
        : factory.namedNode(t.value);
  return new Parser()
    .parse(prefixes + turtle)
    .map((q) => factory.quad(term(q.subject), term(q.predicate), term(q.object)));
}

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** A result with its nested results, sorted, as a comparable value: terms in N-Triples. */
const shown = (result: EngineResult): unknown => [
  result.constraintComponent.value,
  toNT(result.focusNode.term),
  toNT(result.shape.ptr.term),
  result.value ? toNT(result.value.term) : null,
  result.severity.value,
  JSON.stringify(result.args, (_key, value) =>
    (value as Term | null)?.termType ? toNT(value as Term) : value,
  ),
  result.results
    .map(shown)
    .map((nested) => [JSON.stringify(nested), nested] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, nested]) => nested),
];

/** A validator of the shapes in `dataset` with the worker's sh:qualifiedValueShape. */
const workerValidator = (dataset: Dataset) =>
  new Validator(dataset, {
    factory,
    details: true,
    validations: [[factory.namedNode(SH + 'qualifiedValueShape'), compileQualifiedValueShape]],
  });

/**
 * What `run` gives, with the shapes that the engine's ShapeValidator validated during it, and the
 * number of contexts with a report of their own that it made.
 */
async function counted<T>(validator: EngineValidator, run: () => Promise<T>) {
  const [shape] = validator.shapes.values();
  const validations = vi.spyOn(
    Object.getPrototypeOf(shape!.shapeValidator) as EngineShapeValidator,
    'validate',
  );
  const creates = vi.spyOn(
    (Context as { prototype: Pick<EngineContext, 'create'> }).prototype,
    'create',
  );
  try {
    const value = await run();
    return {
      value,
      validated: validations.mock.contexts.map(
        (validator) => (validator as { shape: EngineShape }).shape,
      ),
      children: creates.mock.calls.filter(([options]) => options.child).length,
    };
  } finally {
    validations.mockRestore();
    creates.mockRestore();
  }
}

/** The report of `results`, at most `maxResults` of them with their details. */
function report(results: readonly EngineResult[], maxResults: number) {
  beginReport([]);
  try {
    const budget = budgetOf(maxResults);
    return { kept: keep(results, budget), truncated: budget.truncated };
  } finally {
    endReport();
  }
}

describe("the worker's sh:qualifiedValueShape", () => {
  // ex:N fails through its nested property shape, ex:M through it or its class. Disjoint and plain
  // qualified value shapes, siblings that are named or blank, property shapes that two or three
  // parents share, under a nested shape and an inverse path, and a value shape whose results have a
  // severity that is none of SHACL's, so that a value conforms to it with results.
  const NESTED =
    'ex:N sh:property [sh:path ex:q; sh:minCount 1]. ex:M sh:class ex:B; sh:property [sh:path ex:r; sh:maxCount 1]. ';
  const SHAPES = [
    'ex:S1 sh:targetClass ex:A; sh:property ex:P1, ex:P2, ex:P3. ex:P1 sh:path ex:p; sh:qualifiedValueShape ex:N; sh:qualifiedMaxCount 1; sh:qualifiedValueShapesDisjoint true. ex:P2 sh:path ex:p; sh:qualifiedValueShape ex:M; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true. ex:P3 sh:path ex:p; sh:qualifiedValueShape [sh:class ex:C]; sh:qualifiedMaxCount 0. ex:S0 sh:targetClass ex:C; sh:property ex:P1, ex:P2.',
    'ex:S2 sh:targetClass ex:B; sh:property ex:P1, ex:P4. ex:P4 sh:path ex:p; sh:qualifiedValueShape [sh:class ex:A]; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true.',
    'ex:S3 sh:targetClass ex:C; sh:property [sh:path ex:p; sh:node ex:H]. ex:H sh:property ex:P5, ex:P6. ex:P5 sh:path ex:r; sh:qualifiedValueShape ex:N; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true. ex:P6 sh:path ex:r; sh:qualifiedValueShape ex:M; sh:qualifiedMaxCount 1; sh:qualifiedValueShapesDisjoint false.',
    'ex:S4 sh:targetClass ex:A; sh:property ex:P7, ex:P8. ex:P7 sh:path [sh:inversePath ex:p]; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true. ex:P8 sh:path [sh:inversePath ex:p]; sh:qualifiedValueShape ex:N; sh:qualifiedMaxCount 0; sh:qualifiedValueShapesDisjoint true.',
    'ex:S5 sh:targetSubjectsOf ex:r; sh:property [sh:path ex:r; sh:qualifiedValueShape ex:M; sh:qualifiedMinCount 1; sh:qualifiedMaxCount 2].',
    'ex:S6 sh:targetClass ex:C; sh:property ex:P9, ex:P10. ex:P9 sh:path ex:p; sh:qualifiedValueShape ex:L; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true. ex:P10 sh:path ex:p; sh:qualifiedValueShape ex:N; sh:qualifiedMaxCount 1; sh:qualifiedValueShapesDisjoint true. ex:L sh:class ex:A; sh:severity ex:Note.',
  ];
  const NODES = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5'];

  async function results(dataset: ReturnType<typeof factory.dataset>, compile: unknown) {
    const validator = new Validator(dataset, {
      factory,
      details: true,
      validations: [
        [
          factory.namedNode(SH + 'qualifiedValueShape'),
          compile as (shape: EngineShape) => CompiledConstraint,
        ],
      ],
    });
    return (await validator.validate({ dataset })).results.map(shown);
  }

  /** A dataset of one to three of the shapes and random data, and the seed's random numbers. */
  function corpus(seed: number) {
    const next = random(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
    const shapes = new Set(Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(SHAPES)));
    const data = Array.from({ length: 4 + Math.floor(next() * 14) }, () => {
      const kind = next(),
        subject = 'ex:' + pick(NODES);
      if (kind < 0.3) return `${subject} a ex:${pick(['A', 'B', 'C'])}.`;
      if (kind < 0.5) return `${subject} ex:q ex:${pick(NODES)}.`;
      return `${subject} ex:${pick(['p', 'p', 'r'])} ex:${pick(NODES)}.`;
    });
    return {
      dataset: factory.dataset(quads(`${NESTED}${[...shapes].join(' ')} ${data.join(' ')}`)),
      next,
    };
  }

  it("gives the results of the engine's, in the same order", async () => {
    let failing = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const { dataset } = corpus(seed);
      const engine = await results(dataset, compileQualifiedShape);
      expect({ seed, results: await results(dataset, compileQualifiedValueShape) }).toEqual({
        seed,
        results: engine,
      });
      if (
        engine.some((result) =>
          (result as string[])[0]!.endsWith('QualifiedMinCountConstraintComponent'),
        )
      )
        failing++;
    }
    expect(failing).toBeGreaterThan(100);
  }, 60_000);

  // The report reads the details of a count in their parts, one for each value, and merges them: it
  // keeps the details that it would keep of them as one list.
  it('keeps the details of a count as of one list', async () => {
    let cut = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const { dataset, next } = corpus(seed);
      const { results } = await workerValidator(dataset).validate({ dataset });
      const maxResults = 1 + Math.floor(next() * 12);
      const inParts = report(results, maxResults);
      // Every result, nested ones included, with its details as one list.
      const all = new Set<EngineResult>();
      const add = (result: EngineResult) => {
        if (all.has(result)) return;
        all.add(result);
        result.results.forEach(add);
      };
      results.forEach(add);
      for (const result of all) setDetailParts(result, () => [result.results]);
      expect({ seed, report: inParts }).toEqual({ seed, report: report(results, maxResults) });
      if (inParts.truncated) cut++;
    }
    expect(cut).toBeGreaterThan(40);
  }, 60_000);

  it('works out the sibling shapes of each disjoint shape once', async () => {
    const siblings = 10,
      focusNodes = 50;
    let turtle = `ex:S sh:targetClass ex:A; sh:property ${Array.from({ length: siblings }, (_, i) => `ex:P${i}`).join(', ')}. `;
    for (let i = 0; i < siblings; i++)
      turtle += `ex:P${i} sh:path ex:p; sh:qualifiedValueShape [sh:class ex:C${i}]; sh:qualifiedMaxCount 1; sh:qualifiedValueShapesDisjoint true. `;
    for (let k = 0; k < focusNodes; k++)
      turtle += `ex:a${k} a ex:A; ex:p ex:v${k}. ex:v${k} a ex:C${k % siblings}. `;
    const triples = new Parser().parse(prefixes + turtle).map(
      (q, i): CoreTriple => ({
        id: String(i + 1),
        subject: {
          type: 'iri',
          value:
            q.subject.termType === 'BlankNode' ? 'urn:skolem:' + q.subject.value : q.subject.value,
        },
        predicate: { type: 'iri', value: q.predicate.value },
        object:
          q.object.termType === 'Literal'
            ? { type: 'literal', value: q.object.value, datatype: q.object.datatype.value }
            : {
                type: 'iri',
                value:
                  q.object.termType === 'BlankNode'
                    ? 'urn:skolem:' + q.object.value
                    : q.object.value,
              },
      }),
    );
    const parents = vi.spyOn((PathList as unknown as { prototype: Ptr }).prototype, 'in');
    let response: WorkerResponse | undefined, calls: Parameters<Ptr['in']>[];
    try {
      await validate(
        {
          triples,
          explicitShapes: undefined,
          subject: undefined,
          inspect: false,
          focus: undefined,
          maxResults: 1000,
          maxPathEdges: 2_000_000,
        },
        (answer) => (response = answer),
      );
    } finally {
      calls = [...parents.mock.calls];
      parents.mockRestore();
    }
    expect(response!.result!.valid).toBe(true);
    // The walk from a shape to its parents, once for each of the ten disjoint shapes.
    const walks = calls.filter(([predicates]) =>
      predicates.some((predicate) => predicate.value === SH + 'property'),
    );
    expect(walks).toHaveLength(siblings);
  });

  // The check of the shapes refers each disjoint shape to its siblings, so that a recursion through
  // them is refused: it finds the parents of each shape once, and visits the siblings once for each
  // parent.
  it('checks the shapes of many disjoint siblings in time linear in them', () => {
    const siblings = 5000;
    let turtle = `ex:S sh:targetClass ex:A; sh:property ${Array.from({ length: siblings }, (_, i) => `ex:P${i}`).join(', ')}. `;
    for (let i = 0; i < siblings; i++)
      turtle += `ex:P${i} sh:path ex:p; sh:qualifiedValueShape [sh:class ex:C${i}]; sh:qualifiedMaxCount 1; sh:qualifiedValueShapesDisjoint true. `;
    const shapes = quads(turtle);
    const started = performance.now();
    expect(checkShapes(factory.dataset(shapes)).quads).toHaveLength(shapes.length);
    expect((performance.now() - started) / 1000).toBeLessThan(2);
  });

  it('checks each value once against each qualified value shape of the parent', async () => {
    // Every other sibling has ex:Good, which each value conforms to, and the others a class of their
    // own, which it does not: each count fails.
    const siblings = 40,
      focusNodes = 5;
    let turtle = `ex:Good sh:nodeKind sh:IRI. ex:S sh:targetClass ex:A; sh:property ${Array.from({ length: siblings }, (_, i) => `ex:P${i}`).join(', ')}. `;
    const valueShape = (i: number) => (i % 2 ? `Q${i}` : 'Good');
    for (let i = 0; i < siblings; i++)
      turtle += `ex:P${i} sh:path ex:p; sh:qualifiedValueShape ex:${valueShape(i)}; sh:qualifiedMinCount 2; sh:qualifiedValueShapesDisjoint true. ${i % 2 ? `ex:Q${i} sh:class ex:C${i}. ` : ''}`;
    for (let k = 0; k < focusNodes; k++) turtle += `ex:a${k} a ex:A; ex:p ex:v${k}. `;
    const dataset = factory.dataset(quads(turtle));
    const validator = workerValidator(dataset);
    const [root] = validator.shapes.values();
    const qualified = new Set(
      Array.from({ length: siblings }, (_, i) =>
        root!.validator.shape(root!.ptr.node([factory.namedNode(EX + valueShape(i))])),
      ),
    );
    const {
      value: { results },
      validated,
      children,
    } = await counted(validator, () => validator.validate({ dataset }));
    // At each value, the value is validated once against ex:Good and each class, and every context
    // with a report of its own is that of a validation.
    expect(validated.filter((shape) => qualified.has(shape))).toHaveLength(
      focusNodes * (siblings / 2 + 1),
    );
    expect(children).toBe(validated.length);
    // The counts of ex:Good have the results of the classes at their value as details, one array for
    // each value.
    const good = results.filter(
      (result) => toNT(result.args.qualifiedValueShape as Term) === `<${EX}Good>`,
    );
    expect(good).toHaveLength(focusNodes * (siblings / 2));
    expect(good.every((result) => result.results.length === siblings / 2)).toBe(true);
    expect(new Set(good.map((result) => result.results)).size).toBe(focusNodes);
  });

  // Node shapes that share the disjoint shapes, each the parent of focus nodes of its own class. Every
  // other disjoint shape has ex:Good, which each value conforms to, and the others a class that no
  // value has: each count fails. A value is validated once against each qualified value shape of the
  // parents, whichever parents have it, also where each parent has a qualified value shape of its
  // own, so that the qualified value shapes of the parents differ.
  it('checks each value once against the qualified value shapes of several parents', async () => {
    const parents = 4,
      siblings = 10,
      focusNodes = 8;
    const valueShape = (i: number) => (i % 2 ? `Q${i}` : 'Good');
    for (const own of [false, true]) {
      let turtle = 'ex:Good sh:nodeKind sh:IRI. ';
      for (let k = 0; k < parents; k++) {
        turtle += `ex:N${k} sh:targetClass ex:A${k}; sh:property ${Array.from({ length: siblings }, (_, i) => `ex:P${i}`).join(', ')}. `;
        if (own)
          turtle += `ex:N${k} sh:property ex:U${k}. ex:U${k} sh:path ex:u; sh:qualifiedValueShape ex:QU${k}; sh:qualifiedMaxCount 1. ex:QU${k} sh:class ex:D${k}. `;
      }
      for (let i = 0; i < siblings; i++)
        turtle += `ex:P${i} sh:path ex:p; sh:qualifiedValueShape ex:${valueShape(i)}; sh:qualifiedMinCount 2; sh:qualifiedValueShapesDisjoint true. ${i % 2 ? `ex:Q${i} sh:class ex:C${i}. ` : ''}`;
      for (let f = 0; f < focusNodes; f++)
        turtle += `ex:a${f} a ex:A${f % parents}; ex:p ex:v${f}. `;
      const dataset = factory.dataset(quads(turtle));
      const validator = workerValidator(dataset);
      const [root] = validator.shapes.values();
      const qualified = new Set(
        [
          ...new Set(Array.from({ length: siblings }, (_, i) => valueShape(i))),
          ...(own ? Array.from({ length: parents }, (_, k) => `QU${k}`) : []),
        ].map((name) => root!.validator.shape(root!.ptr.node([factory.namedNode(EX + name)]))),
      );
      const { value, validated, children } = await counted(validator, () =>
        validator.validate({ dataset }),
      );
      expect(validated.filter((shape) => qualified.has(shape))).toHaveLength(
        focusNodes * qualified.size,
      );
      expect(children).toBe(validated.length);
      expect(value.results.map(shown)).toEqual(await results(dataset, compileQualifiedShape));
      // The counts of ex:Good share their details at each value.
      const good = value.results.filter(
        (result) => toNT(result.args.qualifiedValueShape as Term) === `<${EX}Good>`,
      );
      expect(good).toHaveLength((focusNodes * siblings) / 2);
      expect(new Set(good.map((result) => result.results)).size).toBe(focusNodes);
    }
  });

  // Half the siblings have a value shape that each value conforms to, half one that it does not,
  // and one has a value shape whose message is longer than a report holds: every count fails. A
  // count's details are made when they are read, and the report reads them in their parts, each
  // sorted once, as far as it keeps them: the first details of the counts of the conforming value
  // shapes are those of the long message.
  it('reads the details of a count only as far as the report keeps them', async () => {
    const siblings = 40,
      values = 10;
    let turtle = `ex:Long sh:class ex:Never; sh:message "${'x'.repeat(REPORT_MAX_CHARACTERS + 1)}". ex:PLong sh:path ex:p; sh:qualifiedValueShape ex:Long; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true. `;
    for (let i = 0; i < siblings; i++)
      turtle += `ex:P${i} sh:path ex:p; sh:qualifiedValueShape ex:Q${i}; sh:qualifiedMinCount 1; sh:qualifiedValueShapesDisjoint true. ex:Q${i} ${i % 2 ? `sh:class ex:C${i}` : 'sh:nodeKind sh:IRI'}. `;
    turtle += `ex:S sh:targetNode ex:a; sh:property ex:PLong, ${Array.from({ length: siblings }, (_, i) => `ex:P${i}`).join(', ')}. `;
    for (let v = 0; v < values; v++) turtle += `ex:a ex:p ex:v${v}. `;
    const dataset = factory.dataset(quads(turtle));
    const { results } = await workerValidator(dataset).validate({ dataset });
    expect(results).toHaveLength(siblings + 1);
    for (const result of results)
      expect(Object.getOwnPropertyDescriptor(result, 'results')?.get).toBeTypeOf('function');
    // Each distinct detail counts the reads of its focus node, which its sort key and its result in
    // the report read; each count, the reads of its details as one list.
    const details = new Set(results.flatMap((result) => result.results));
    let focusNodeReads = 0,
      detailReads = 0;
    for (const detail of details) {
      const { focusNode } = detail;
      Object.defineProperty(detail, 'focusNode', {
        get: () => (focusNodeReads++, focusNode),
      });
    }
    for (const result of results) {
      const { get } = Object.getOwnPropertyDescriptor(result, 'results')!;
      Object.defineProperty(result, 'results', {
        get: () => (detailReads++, get!.call(result) as unknown),
      });
    }
    const { kept, truncated } = report(results, 1000);
    expect(truncated).toBe(true);
    expect(kept).toHaveLength(siblings + 1);
    // The counts of a class keep the results of their class; the others none, as the first of their
    // details, of the long message, does not fit.
    for (const { shapeId, details } of kept) {
      const name = shapeId.slice(EX.length);
      expect(details, name).toHaveLength(
        name !== 'PLong' && Number(name.slice(1)) % 2 ? values : 0,
      );
    }
    expect(detailReads).toBe(0);
    expect(focusNodeReads).toBeLessThan(4 * details.size);
  });
});
