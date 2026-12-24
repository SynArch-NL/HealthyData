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
import { EACH_LIST_CONSTRAINTS } from '../../src/validation/shacl/worker/validate';
import { testConfig } from '../test-config.helper';

// HD validates each list of sh:and, sh:or and sh:xone on a shape as a constraint of its own (#301).
// shacl-engine joins the members of all lists of one parameter into one list: a shape with two
// lists of sh:or accepted a node that conforms to a member of either. In SHACL Core each value of a
// parameter is a constraint of its own (§2.1.1). So with one list HD's checks give the engine's
// results, and with several the results of the same shape split into one shape for each list, apart
// from the shape.

const EX = 'https://logical-lists.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <${SH}>. `;

type Parameter = 'and' | 'or' | 'xone';
const PARAMETERS: readonly Parameter[] = ['and', 'or', 'xone'];

/**
 * The shapes that the lists name, each with at most one list of a logical parameter, which the
 * engine's own checks get right: a class, a property shape, a node kind, a warning, and nested
 * logical constraints.
 */
const MEMBERS = {
  'ex:MA': 'ex:MA sh:class ex:A.',
  'ex:MB': 'ex:MB sh:class ex:B.',
  'ex:MC': 'ex:MC sh:class ex:C.',
  'ex:MQ': 'ex:MQ sh:property ex:MQP. ex:MQP sh:path ex:q; sh:minCount 1.',
  'ex:MI': 'ex:MI sh:nodeKind sh:IRI.',
  'ex:MW': 'ex:MW sh:class ex:D; sh:severity sh:Warning.',
  'ex:MO': 'ex:MO sh:or (ex:MA ex:MB).',
  'ex:MX': 'ex:MX sh:xone (ex:MA ex:MC); sh:and (ex:MQ).',
} as const;
type Member = keyof typeof MEMBERS;
const MEMBER_NAMES = Object.keys(MEMBERS) as Member[];
const MEMBER_SHAPES = Object.values(MEMBERS).join(' ');

/**
 * A shape with lists of logical parameters, on a node shape or on a property shape with the path
 * ex:p, with the target class ex:T, and with an extra triple of the shape such as a severity.
 */
interface Shape {
  readonly kind: 'node' | 'property';
  readonly lists: readonly (readonly [Parameter, readonly Member[]])[];
  readonly extra?: string;
}

/** The Turtle of a shape: one shape, or with `split` one shape for each of its lists. */
function shapesOf({ kind, lists: written, extra }: Shape, split = false): string {
  // An empty list is rdf:nil: one value of its parameter, however often it is written.
  const lists = written.filter(
    ([parameter, members], i) =>
      members.length > 0 ||
      written.findIndex((list) => list[0] === parameter && list[1].length === 0) === i,
  );
  const constraints = (group: Shape['lists']) =>
    group
      .map(([parameter, members]) => `sh:${parameter} (${members.join(' ')})`)
      .concat(extra ? [extra] : [])
      .join('; ');
  return (
    (split ? lists.map((list) => [list]) : [lists])
      .map((group, i) =>
        kind === 'node'
          ? `ex:S${i} sh:targetClass ex:T; ${constraints(group)}. `
          : `ex:S${i} sh:targetClass ex:T; sh:property ex:P${i}. ` +
            `ex:P${i} sh:path ex:p; ${constraints(group)}. `,
      )
      .join('') + MEMBER_SHAPES
  );
}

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

/** The engine's results, with HD's checks of the three in place of its own when `own`. */
async function engineResults(turtle: string, own: boolean): Promise<readonly EngineResult[]> {
  const dataset = factory.dataset(quads(turtle));
  const validations = own ? EACH_LIST_CONSTRAINTS : [];
  return (
    await new Validator(dataset, { factory, details: true, validations }).validate({ dataset })
  ).results;
}

const nt = (term: Term | null | undefined) => (term ? toNT(term) : null);
type Fields = Record<string, unknown>;
/**
 * Every field of a result that a report or a message can show, the nested results with all of
 * theirs, and with `shape` its shape.
 */
const fieldsOf = (result: EngineResult, shape = true): Fields => ({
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
  details: result.results.map((nested) => fieldsOf(nested)),
});
const sorted = <T>(items: readonly T[]) => items.map((item) => JSON.stringify(item)).sort();

/** The results of the engine without the shape, sorted. */
const resultsOf = async (turtle: string, own: boolean) =>
  sorted((await engineResults(turtle, own)).map((r) => fieldsOf(r, false)));

/**
 * Expects the results of a shape with HD's checks to be those of the engine's own checks on the
 * shape split into one shape for each list, apart from the shape, and returns the latter.
 */
async function expectSplitResults(shape: Shape, data: string): Promise<string[]> {
  const split = await resultsOf(shapesOf(shape, true) + data, false);
  expect(await resultsOf(shapesOf(shape) + data, true)).toEqual(split);
  return split;
}

// Two lists, (ex:MA ex:MB) and (ex:MC ex:MQ), and data in which a node of the target class ex:T
// conforms to none of their members, to one or to more: on a node shape the node itself, on a
// property shape its value ex:v of ex:p.
const LISTS = [
  ['ex:MA', 'ex:MB'],
  ['ex:MC', 'ex:MQ'],
] as const satisfies readonly (readonly Member[])[];
const DATA = {
  none: 'ex:D',
  'one of the first': 'ex:A',
  'one of each': 'ex:A, ex:C',
  'two of the first': 'ex:A, ex:B',
  'two of each': 'ex:A, ex:B, ex:C; ex:q ex:w',
} as const;
const dataOf = (kind: Shape['kind'], types: string) =>
  kind === 'node' ? `ex:n a ex:T, ${types}.` : `ex:n a ex:T; ex:p ex:v. ex:v a ${types}.`;
const KINDS = ['node', 'property'] as const;

// Random shapes and data: lists of 0 to 3 members, on node shapes and property shapes, with a
// severity or a message of the shape at times, over nodes with random classes, ex:q values and ex:p
// values, some of them literals.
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
/** A random shape and data; `lists` gives the number of lists of each parameter it has. */
function randomCase(seed: number, lists: (next: () => number) => number): [Shape, string] {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const parameters = PARAMETERS.filter(() => next() < 0.5);
  if (parameters.length === 0) parameters.push(pick(PARAMETERS));
  const shape: Shape = {
    kind: pick(KINDS),
    lists: parameters.flatMap((parameter) =>
      Array.from(
        { length: lists(next) },
        () =>
          [
            parameter,
            Array.from({ length: Math.floor(next() * 4) }, () => pick(MEMBER_NAMES)),
          ] as const,
      ),
    ),
    ...(next() < 0.15
      ? { extra: pick(['sh:severity sh:Warning', 'sh:message "Not {$value}"']) }
      : {}),
  };
  const data = ['n0', 'n1', 'n2', 'n3']
    .map((node) => {
      const facts = [
        ...['T', 'A', 'B', 'C', 'D'].filter(() => next() < 0.4).map((c) => `a ex:${c}`),
        ...(next() < 0.4 ? ['ex:q ex:w'] : []),
        ...['n0', 'n1', 'n2', 'n3', '"n4"']
          .filter(() => next() < 0.3)
          .map((value) => `ex:p ${value.startsWith('"') ? value : `ex:${value}`}`),
      ];
      return facts.length ? `ex:${node} ${facts.join('; ')}. ` : '';
    })
    .join('');
  return [shape, data];
}
const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

describe('the checks that HD runs for each list of sh:and, sh:or and sh:xone', () => {
  it.each(PARAMETERS.flatMap((parameter) => KINDS.map((kind) => [parameter, kind] as const)))(
    "give the engine's results, in its order, for one list of sh:%s on a %s shape",
    async (parameter, kind) => {
      let results = 0;
      for (const members of [
        ...LISTS,
        [],
        ['ex:MA', 'ex:MA'],
        ['ex:MW', 'ex:MI', 'ex:MX'],
      ] as const)
        for (const extra of [undefined, 'sh:severity sh:Warning', 'sh:message "Not {$value}"'])
          for (const types of Object.values(DATA)) {
            const shape: Shape = {
              kind,
              lists: [[parameter, members]],
              ...(extra ? { extra } : {}),
            };
            const turtle = shapesOf(shape) + dataOf(kind, types);
            const engine = (await engineResults(turtle, false)).map((r) => fieldsOf(r));
            expect((await engineResults(turtle, true)).map((r) => fieldsOf(r))).toEqual(engine);
            results += engine.length;
          }
      expect(results).toBeGreaterThan(0);
    },
  );

  it("give the engine's results, in its order, for one list of each parameter on random shapes", async () => {
    let results = 0;
    for (const seed of SEEDS) {
      const [shape, data] = randomCase(seed, () => 1);
      const turtle = shapesOf(shape) + data;
      const engine = (await engineResults(turtle, false)).map((r) => fieldsOf(r));
      expect(
        (await engineResults(turtle, true)).map((r) => fieldsOf(r)),
        `seed ${seed}`,
      ).toEqual(engine);
      results += engine.length;
    }
    expect(results).toBeGreaterThan(SEEDS.length);
  });

  // The oracle: the engine's own checks, on the shape split into one shape for each list.
  it.each(
    PARAMETERS.flatMap((parameter) =>
      KINDS.flatMap((kind) =>
        Object.entries(DATA).map(([name, types]) => [parameter, kind, name, types] as const),
      ),
    ),
  )(
    'give for two lists of sh:%s on a %s shape, with a node of %s, the results of one shape for each list',
    async (parameter, kind, _name, types) => {
      const shape: Shape = { kind, lists: LISTS.map((members) => [parameter, members] as const) };
      await expectSplitResults(shape, dataOf(kind, types));
    },
  );

  it.each([
    [
      'an empty list of sh:or',
      [
        ['or', []],
        ['or', ['ex:MA']],
      ],
    ],
    [
      'an empty list of sh:xone',
      [
        ['xone', ['ex:MA']],
        ['xone', []],
      ],
    ],
    [
      'an empty list of sh:and',
      [
        ['and', []],
        ['and', ['ex:MC']],
      ],
    ],
    [
      'three lists of sh:or',
      [
        ['or', ['ex:MA']],
        ['or', ['ex:MB']],
        ['or', ['ex:MC']],
      ],
    ],
    [
      'a list twice',
      [
        ['xone', ['ex:MA', 'ex:MC']],
        ['xone', ['ex:MA', 'ex:MC']],
      ],
    ],
    [
      'lists of each parameter',
      [
        ['and', ['ex:MA']],
        ['or', ['ex:MB']],
        ['and', ['ex:MQ']],
        ['xone', ['ex:MW']],
        ['or', ['ex:MC']],
      ],
    ],
  ] as const)('give for %s the results of one shape for each list', async (_name, lists) => {
    for (const kind of KINDS)
      for (const types of Object.values(DATA))
        await expectSplitResults({ kind, lists }, dataOf(kind, types));
  });

  it('give for several lists of a parameter on random shapes the results of one shape for each list', async () => {
    let results = 0,
      joined = 0;
    for (const seed of SEEDS) {
      const [shape, data] = randomCase(seed, (next) => 1 + Math.floor(next() * 3));
      const split = await expectSplitResults(shape, data).catch((error: unknown) => {
        throw new Error(`seed ${seed}: ${String(error)}`);
      });
      results += split.length;
      // The cases that the engine's own checks, which join the lists, get wrong.
      const theirs = await resultsOf(shapesOf(shape) + data, false);
      if (JSON.stringify(theirs) !== JSON.stringify(split)) joined += 1;
    }
    expect(results).toBeGreaterThan(SEEDS.length);
    expect(joined).toBeGreaterThan(SEEDS.length / 4);
  });

  // So that an update of the engine that validates each list shows: HD's checks can then go.
  it.each(PARAMETERS)(
    'are needed: shacl-engine itself joins the lists of sh:%s',
    async (parameter) => {
      const shape: Shape = {
        kind: 'node',
        lists: LISTS.map((members) => [parameter, members] as const),
      };
      const data = dataOf(
        'node',
        parameter === 'xone' ? DATA['one of each'] : DATA['one of the first'],
      );
      expect(await resultsOf(shapesOf(shape) + data, false)).not.toEqual(
        await resultsOf(shapesOf(shape, true) + data, false),
      );
    },
  );
});

describe('several lists of sh:and, sh:or and sh:xone, in a validation', () => {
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
        : { type: 'iri' as const, value: t.termType === 'BlankNode' ? `${EX}${t.value}` : t.value };
    return new Parser().parse(prefixes + turtle).map((q, index) => ({
      id: String(index + 1),
      subject: term(q.subject),
      predicate: term(q.predicate),
      object: term(q.object),
    }));
  }
  /** A report result by what tells the results of the reproductions apart. */
  const summary = (error: ShapeValidationError) => ({
    code: error.code,
    focusNode: error.focusNode,
    constraintComponent: error.constraintComponent,
    details: (error.details ?? []).map((detail) => detail.expectedClass).sort(),
  });

  // The reproductions of #301.
  it('reports a node that conforms to a member of the first list of sh:or and to none of the second', async () => {
    const report = await service.validate(
      triples(`ex:S a sh:NodeShape; sh:targetNode ex:x; sh:or ([sh:class ex:A] [sh:class ex:B]);
        sh:or ([sh:class ex:C] [sh:class ex:D]). ex:x a ex:A.`),
    );
    expect(report.valid).toBe(false);
    expect(report.errors.map(summary)).toEqual([
      {
        code: 'OrViolation',
        focusNode: `${EX}x`,
        constraintComponent: `${SH}OrConstraintComponent`,
        details: [`${EX}C`, `${EX}D`],
      },
    ]);
  });

  it('accepts a node that conforms to exactly one member of each list of sh:xone', async () => {
    const report = await service.validate(
      triples(`ex:S a sh:NodeShape; sh:targetNode ex:x; sh:xone ([sh:class ex:A] [sh:class ex:B]);
        sh:xone ([sh:class ex:C] [sh:class ex:D]). ex:x a ex:A, ex:C.`),
    );
    expect(report).toMatchObject({ valid: true, conforms: true, errors: [], warnings: [] });
  });

  it('reports each list of sh:and that a node does not conform to', async () => {
    const report = await service.validate(
      triples(`ex:S a sh:NodeShape; sh:targetNode ex:x; sh:and ([sh:class ex:A]);
        sh:and ([sh:class ex:C]). ex:x a ex:B.`),
    );
    expect(report.valid).toBe(false);
    expect(
      report.errors.map(summary).sort((a, b) => (a.details[0]! < b.details[0]! ? -1 : 1)),
    ).toEqual(
      [`${EX}A`, `${EX}C`].map((expected) => ({
        code: 'AndViolation',
        focusNode: `${EX}x`,
        constraintComponent: `${SH}AndConstraintComponent`,
        details: [expected],
      })),
    );
  });

  // A report result without the shape, which differs between one shape and one for each list.
  const withoutShape = ({ shapeId: _id, sourceShape: _shape, ...rest }: ShapeValidationError) =>
    rest;
  it.each(
    PARAMETERS.flatMap((parameter) =>
      KINDS.flatMap((kind) =>
        Object.entries(DATA).map(([name, types]) => [parameter, kind, name, types] as const),
      ),
    ),
  )(
    'judges two lists of sh:%s on a %s shape, with a node of %s, as one shape for each list',
    async (parameter, kind, _name, types) => {
      const shape: Shape = { kind, lists: LISTS.map((members) => [parameter, members] as const) };
      const data = dataOf(kind, types);
      const split = await service.validate(triples(shapesOf(shape, true) + data));
      const ours = await service.validate(triples(shapesOf(shape) + data));
      expect(ours.valid).toBe(split.valid);
      expect(sorted(ours.errors.map(withoutShape))).toEqual(sorted(split.errors.map(withoutShape)));
      expect(sorted((ours.warnings ?? []).map(withoutShape))).toEqual(
        sorted((split.warnings ?? []).map(withoutShape)),
      );
    },
  );
});
