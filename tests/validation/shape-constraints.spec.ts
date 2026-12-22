import { Parser, type Term as N3Term } from 'n3';
import Context from 'shacl-engine/lib/Context.js';
import Shape from 'shacl-engine/lib/Shape.js';
import { describe, expect, it, vi } from 'vitest';

import {
  type EngineContext,
  type EngineReport,
  type EngineResult,
  type EngineShape,
  factory,
  type Quad,
  replaceShapeValidation,
  type Term,
  toNT,
  Validator,
} from '../../src/validation/shacl/worker/engine';
import { inOrder, nestedResults, runResults } from '../../src/validation/shacl/worker/report';
import { WORKER_CONSTRAINTS } from '../../src/validation/shacl/worker/validate';

// The worker validates a value against shapes with constraints of its own: sh:node, sh:not, sh:and,
// sh:or, sh:xone and sh:qualifiedValueShape (#102, ADR 0006). They give the results of the engine's,
// and a validation that reaches a shape again shares its results instead of copying them. A result
// holds the validations of its shapes as its details, which the report reads as far as it keeps
// them, and only a test that fails gives a result.

const EX = 'https://constraints.test/';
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

// The worker's validation of a shape, which shares its results; and the validation of SHACL Core,
// which validates a shape again each time that a constraint reaches it.
const shared = (Shape as { prototype: { validate: (context: EngineContext) => unknown } }).prototype
  .validate as (this: EngineShape, context: EngineContext) => Promise<EngineContext>;
async function again(this: EngineShape, context: EngineContext): Promise<EngineContext> {
  await this.shapeValidator.validate(context);
  return context;
}

const REPLACED = ['node', 'not', 'and', 'or', 'xone', 'qualifiedValueShape'].map(
  (name) => SH + name,
);

/** The results of a validation of the dataset, with the worker's constraints or the engine's. */
async function resultsOf(store: Iterable<Quad>, constraints: 'worker' | 'engine') {
  const dataset = factory.dataset([...store]);
  const validator = new Validator(dataset, {
    factory,
    details: true,
    validations:
      constraints === 'worker'
        ? WORKER_CONSTRAINTS
        : WORKER_CONSTRAINTS.filter(([parameter]) => !REPLACED.includes(parameter.value)),
  });
  if (constraints === 'worker') {
    const results = runResults(undefined);
    results.add(await validator.validate({ dataset }));
    const { violations, others } = results.lists();
    return [...inOrder(violations), ...inOrder(others)];
  }
  replaceShapeValidation(again);
  try {
    return (await validator.validate({ dataset })).results;
  } finally {
    replaceShapeValidation(shared);
  }
}

/**
 * Results as comparable content, each distinct result once, sorted: SHACL Core has a copy of a
 * result for each route by which the shapes reach it. Terms in N-Triples; the details of a result
 * likewise. Not the value of a result that its constraint does not name: the report does not show
 * it, and a result of a nested shape takes it from the context in which the shape is validated
 * first, as with the engine's own memo of a validation.
 */
function contentOf(results: readonly EngineResult[]): string[] {
  const named = ['Datatype', 'NodeKind', 'Node', 'Not', 'And', 'Or', 'Xone'].map(
    (name) => `${SH}${name}ConstraintComponent`,
  );
  const shown = (result: EngineResult) =>
    JSON.stringify([
      result.constraintComponent.value,
      toNT(result.focusNode.term),
      toNT(result.shape.ptr.term),
      named.includes(result.constraintComponent.value) ? toNT(result.value!.term) : null,
      result.path?.map((step) => [step.start, step.quantifier, step.predicates.map(toNT)]) ?? null,
      result.severity.value,
      JSON.stringify(result.args, (_key, value) =>
        (value as Term | null)?.termType ? toNT(value as Term) : value,
      ),
      result.message.map((message) => [message.value, message.language]),
      contentOf(nestedResults(result)),
    ]);
  return [...new Set(results.map(shown))].sort();
}

/**
 * The number of results that the reports of a validation hold, and the details of those results:
 * every report that a context of the engine made, the details that are arrays, each array once.
 */
async function held(store: Iterable<Quad>): Promise<number> {
  const dataset = factory.dataset([...store]);
  const reports = new Set<EngineReport>();
  const create = vi.spyOn(
    (Context as { prototype: Pick<EngineContext, 'create'> }).prototype,
    'create',
  );
  let root: EngineReport;
  try {
    root = await new Validator(dataset, {
      factory,
      details: true,
      validations: WORKER_CONSTRAINTS,
    }).validate({ dataset });
  } finally {
    for (const context of create.mock.results)
      if (context.type === 'return') reports.add((context.value as EngineContext).report);
    create.mockRestore();
  }
  reports.add(root);
  const arrays = new Set<readonly EngineResult[]>();
  const add = (results: readonly EngineResult[]) => {
    if (arrays.has(results)) return;
    arrays.add(results);
    for (const result of results) add(result.results);
  };
  for (const report of reports) add(report.results);
  return [...arrays].reduce((sum, results) => sum + results.length, 0);
}

describe("the worker's constraints that validate a value against shapes", () => {
  // ex:N fails through its nested property shape, ex:M through it or its class, ex:L only with a
  // severity that is none of SHACL's, so that a value conforms to it with results. Qualified counts
  // with a minimum, a maximum or both, that parents share, under sh:node and an inverse path, the
  // logical constraints with shapes that fail, conform and conform with results, a message of the
  // shape, and shapes that reach one shape by several routes.
  const NESTED =
    'ex:N sh:property [sh:path ex:q; sh:minCount 1]. ex:M sh:class ex:B; sh:property [sh:path ex:r; sh:maxCount 1]. ex:L sh:class ex:A; sh:severity ex:Note. ';
  const SHAPES = [
    'ex:S1 sh:targetClass ex:A; sh:property ex:P1, ex:P2, ex:P3. ex:P1 sh:path ex:p; sh:qualifiedValueShape ex:N; sh:qualifiedMaxCount 1. ex:P2 sh:path ex:p; sh:qualifiedValueShape ex:M; sh:qualifiedMinCount 1. ex:P3 sh:path ex:p; sh:qualifiedValueShape [sh:class ex:C]; sh:qualifiedMaxCount 0. ex:S0 sh:targetClass ex:C; sh:property ex:P1, ex:P2.',
    'ex:S2 sh:targetClass ex:B; sh:property ex:P1, ex:P4. ex:P4 sh:path [sh:inversePath ex:p]; sh:qualifiedValueShape [sh:class ex:A]; sh:qualifiedMinCount 1; sh:qualifiedMaxCount 2.',
    'ex:S3 sh:targetClass ex:C; sh:property [sh:path ex:p; sh:node ex:H]. ex:H sh:property ex:P5, ex:P6. ex:P5 sh:path ex:r; sh:qualifiedValueShape ex:N; sh:qualifiedMinCount 1. ex:P6 sh:path ex:r; sh:qualifiedValueShape ex:M; sh:qualifiedMaxCount 1; sh:qualifiedValueShapesDisjoint false.',
    'ex:S4 sh:targetClass ex:A; sh:node ex:N, ex:M, ex:L; sh:not ex:N, ex:L.',
    'ex:S5 sh:targetSubjectsOf ex:r; sh:property [sh:path ex:r; sh:qualifiedValueShape ex:L; sh:qualifiedMinCount 1; sh:qualifiedMaxCount 2].',
    'ex:S6 sh:targetClass ex:B; sh:and (ex:N ex:M); sh:or (ex:N ex:L [sh:class ex:C]).',
    'ex:S7 sh:targetClass ex:C; sh:property [sh:path ex:p; sh:xone (ex:N ex:M ex:L); sh:severity sh:Warning].',
    'ex:S8 sh:targetObjectsOf ex:p; sh:not [sh:property [sh:path ex:q; sh:qualifiedValueShape ex:M; sh:qualifiedMinCount 1]].',
    'ex:S9 sh:targetClass ex:A; sh:property [sh:path ex:p; sh:node ex:H; sh:or (ex:H ex:N); sh:and (ex:L ex:M)].',
    'ex:S10 sh:targetClass ex:B; sh:property [sh:path ex:p; sh:qualifiedValueShape ex:N; sh:qualifiedMinCount 2; sh:message "Two of ex:N"@en].',
    'ex:S11 sh:targetClass ex:C; sh:xone (ex:L [sh:not ex:M] [sh:node ex:N]).',
  ];
  const NODES = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5'];

  it("give the results of the engine's, each distinct result once, with the same details", async () => {
    const components = new Map<string, number>();
    let invalid = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const next = random(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      const shapes = new Set(
        Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(SHAPES)),
      );
      const data = Array.from({ length: 4 + Math.floor(next() * 14) }, () => {
        const kind = next(),
          subject = 'ex:' + pick(NODES);
        if (kind < 0.3) return `${subject} a ex:${pick(['A', 'B', 'C'])}.`;
        if (kind < 0.5) return `${subject} ex:q ex:${pick(NODES)}.`;
        return `${subject} ex:${pick(['p', 'p', 'r'])} ex:${pick(NODES)}.`;
      });
      const dataset = quads(`${NESTED}${[...shapes].join(' ')} ${data.join(' ')}`);
      const worker = await resultsOf(dataset, 'worker');
      const engine = await resultsOf(dataset, 'engine');
      expect({ seed, results: contentOf(worker) }).toEqual({ seed, results: contentOf(engine) });
      const valid = (results: readonly EngineResult[]) =>
        !results.some((result) => result.severity.value === SH + 'Violation');
      expect({ seed, valid: valid(worker) }).toEqual({ seed, valid: valid(engine) });
      if (!valid(worker)) invalid++;
      for (const result of worker)
        components.set(
          result.constraintComponent.value,
          (components.get(result.constraintComponent.value) ?? 0) + 1,
        );
    }
    expect(invalid).toBeGreaterThan(300);
    // Each of the worker's constraints fails in the corpus, with and without details.
    for (const component of [
      'Node',
      'Not',
      'And',
      'Or',
      'Xone',
      'QualifiedMinCount',
      'QualifiedMaxCount',
    ])
      expect({ component, failed: components.get(`${SH}${component}ConstraintComponent`) }).toEqual(
        {
          component,
          failed: expect.any(Number),
        },
      );
  }, 60_000);

  // F focus nodes share one value v, where a qualified value shape ex:Q fails with K results of its
  // nested property shape. ex:Q is validated at v once, and a context that reaches it again gets its
  // results by reference: the reports hold its K results once, and a count that fails holds one
  // result, whose details are made only when the report reads them. A constraint validates a shape
  // at a node without the paths by which its context reached the node, so the focus nodes share
  // the validation also under sh:node and the logical constraints of a property shape.
  it('hold the results of a shape that the contexts reach again once', async () => {
    const F = 30,
      K = 20;
    const store = (count: string) => {
      let turtle = `ex:S sh:targetClass ex:A; sh:property [sh:path ex:p; sh:qualifiedValueShape ex:Q; ${count}]. ex:Q sh:property [sh:path ex:r; sh:datatype ex:Integer]. `;
      for (let k = 0; k < F; k++) turtle += `ex:a${k} a ex:A; ex:p ex:v. `;
      for (let k = 0; k < K; k++) turtle += `ex:v ex:r "v${k}". `;
      return quads(turtle);
    };
    // The count passes, and fails at every focus node.
    expect(await held(store('sh:qualifiedMaxCount 5'))).toBe(K);
    expect(await held(store('sh:qualifiedMinCount 1'))).toBe(K + F);
    // So with sh:node and the logical constraints, where the value is the focus node.
    for (const constraint of [
      'sh:node ex:Q',
      'sh:not ex:I',
      'sh:and (ex:Q ex:I)',
      'sh:or (ex:Q ex:Q2)',
      'sh:xone (ex:Q ex:Q2)',
    ]) {
      let turtle = `ex:I sh:nodeKind sh:IRI. ex:Q sh:property ex:X. ex:Q2 sh:property ex:X. ex:X sh:path ex:r; sh:datatype ex:Integer. ex:S0 sh:targetNode ex:v; sh:property ex:X. `;
      for (let k = 0; k < F; k++) turtle += `ex:S${k + 1} sh:targetNode ex:v; ${constraint}. `;
      for (let k = 0; k < K; k++) turtle += `ex:v ex:r "v${k}". `;
      expect({ constraint, held: await held(quads(turtle)) }).toEqual({
        constraint,
        held: K + F,
      });
    }
    // So in a property shape, whose focus nodes reach the value by paths of their own.
    for (const constraint of ['sh:node ex:Q', 'sh:or (ex:Q ex:Q2)', 'sh:xone (ex:Q ex:Q2)']) {
      let turtle = `ex:Q sh:property ex:X. ex:Q2 sh:property ex:X. ex:X sh:path ex:r; sh:datatype ex:Integer. ex:S sh:targetClass ex:A; sh:property [sh:path ex:p; ${constraint}]. `;
      for (let k = 0; k < F; k++) turtle += `ex:a${k} a ex:A; ex:p ex:v. `;
      for (let k = 0; k < K; k++) turtle += `ex:v ex:r "v${k}". `;
      expect({ constraint, held: await held(quads(turtle)) }).toEqual({
        constraint,
        held: K + F,
      });
    }
  });

  // A chain of D property shapes, each with a result of its own and the next as its nested property
  // shape: each level's report holds its own result, not a copy of those below it.
  it('hold the results of a chain of nested shapes once', async () => {
    const D = 30;
    let turtle = 'ex:S sh:targetNode ex:x; sh:property ex:B0. ';
    for (let level = 0; level < D; level++)
      turtle += `ex:B${level} sh:path ex:p; sh:minCount 2; sh:property ex:B${level + 1}. `;
    turtle += `ex:B${D} sh:path ex:p; sh:minCount 2. ex:x ex:p ex:x.`;
    expect(await held(quads(turtle))).toBe(D + 1);
  });
});
