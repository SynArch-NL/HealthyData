import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Parser, type Term as N3Term } from 'n3';
import { describe, expect, it } from 'vitest';

import type { CoreTerm, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { identifyContexts } from '../../src/validation/shacl/worker/engine';
import type { WorkerResponse } from '../../src/validation/shacl/worker/protocol';
import type { ShapeValidationError } from '../../src/validation/shacl/validation.types';
import { contextId } from '../../src/validation/shacl/worker/report';
import { validate } from '../../src/validation/shacl/worker/validate';

// The engine validates a shape once for each focus node and paths of the value in a run, and the
// worker gives every context that reaches the shape again all of its results (#102, #76). The engine
// replayed only the results of the shape's own constraints, so a shape that failed only through a
// nested property shape conformed the second time. A full validation is one run for all shapes, an
// incremental one a run for each shape: both must give the reports that SHACL Core gives, which is
// what a run gives that validates every shape again, with each distinct result once: such a run has
// a copy of a result for each route by which the shapes reach it.

const EX = 'https://replays.test/';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <http://www.w3.org/ns/shacl#>. `;

/** Turtle as HD stores it: blank nodes become IRIs. */
function parse(turtle: string, firstId = 1): CoreTriple[] {
  const term = (value: N3Term): CoreTerm =>
    value.termType === 'Literal'
      ? { type: 'literal', value: value.value, datatype: value.datatype.value }
      : {
          type: 'iri',
          value: value.termType === 'BlankNode' ? 'urn:skolem:' + value.value : value.value,
        };
  return new Parser().parse(prefixes + turtle).map((q, index) => ({
    id: String(firstId + index),
    subject: term(q.subject),
    predicate: term(q.predicate),
    object: term(q.object),
  }));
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

const NODES = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5'];

/**
 * The worker's validation in this process: in one run for all shapes (`full`), in a run for each
 * shape with every node as a focus node (`per shape`, as an incremental validation runs), or as
 * SHACL Core has it, with every validation of a shape made again (`shacl`).
 */
async function report(
  triples: CoreTriple[],
  mode: 'full' | 'per shape' | 'shacl',
): Promise<WorkerResponse> {
  let validations = 0;
  if (mode === 'shacl') identifyContexts(() => String(validations++));
  let response: WorkerResponse | undefined;
  try {
    await validate(
      {
        triples,
        explicitShapes: undefined,
        subject: undefined,
        inspect: false,
        focus:
          mode === 'per shape'
            ? NODES.map((node) => ({ type: 'iri', value: EX + node }))
            : undefined,
        maxResults: 1000,
        maxPathEdges: Number.MAX_SAFE_INTEGER,
      },
      (answer) => (response = answer),
    );
  } finally {
    identifyContexts(contextId);
  }
  return response!;
}
const results = (response: WorkerResponse) =>
  [...(response.result?.errors ?? []), ...(response.result?.warnings ?? [])]
    .map((result) => JSON.stringify(result))
    .sort();
/**
 * The results each once, and their details: a validation hands each distinct result on once, where
 * SHACL Core, which validates a shape again on each route that reaches it, has a copy for each route.
 */
const distinct = (response: WorkerResponse) => {
  const once = (list: readonly ShapeValidationError[]): string[] => [
    ...new Set(
      list.map((result) =>
        JSON.stringify({
          ...result,
          details: once(result.details ?? []).map((d) => JSON.parse(d)),
        }),
      ),
    ),
  ];
  return once([...(response.result?.errors ?? []), ...(response.result?.warnings ?? [])]).sort();
};

describe('the replays of a shape that a validation reaches again', () => {
  // ex:N fails only through its nested property shape; ex:M through its nested property shape or
  // its class; the property shape ex:PN only through its own nested property shape. The shapes reach
  // them more than once: from two root shapes, from two property shapes on one path, from the
  // members of a logical constraint side by side, as qualified value shapes, and ex:PN from a root
  // shape and from a node shape at one focus node.
  const NESTED =
    'ex:N sh:property [sh:path ex:q; sh:minCount 1]. ex:M sh:class ex:B; sh:property [sh:path ex:r; sh:maxCount 1]. ex:PN sh:path ex:p; sh:property [sh:path ex:q; sh:minCount 1]. ';
  const SHAPES = [
    'ex:S1 sh:targetClass ex:A; sh:node ex:N.',
    'ex:S2 sh:targetClass ex:A; sh:or (ex:N [sh:class ex:B]).',
    'ex:S3 sh:targetClass ex:A; sh:not ex:N.',
    'ex:S4 sh:targetClass ex:A; sh:xone (ex:N ex:M).',
    'ex:S5 sh:targetClass ex:B; sh:property [sh:path ex:p; sh:node ex:N], [sh:path ex:p; sh:or (ex:N ex:M)].',
    'ex:S6 sh:targetClass ex:B; sh:property [sh:path ex:p; sh:qualifiedValueShape ex:N; sh:qualifiedMinCount 1], [sh:path ex:p; sh:qualifiedValueShape ex:N; sh:qualifiedMaxCount 1].',
    'ex:S8 sh:targetClass ex:C; sh:and (ex:M1 ex:M2). ex:M1 sh:node ex:N. ex:M2 sh:or (ex:N ex:M).',
    'ex:S9 sh:targetSubjectsOf ex:p; sh:property [sh:path ex:p; sh:not ex:N; sh:severity sh:Warning].',
    'ex:S10 sh:targetClass ex:A; sh:property [sh:path [sh:inversePath ex:p]; sh:xone (ex:N [sh:class ex:C])].',
    // ex:L fails by its own class, after a nested property shape that the engine awaits first.
    'ex:L sh:property [sh:path ex:r; sh:maxCount 9]; sh:class ex:C. ex:S12 sh:targetClass ex:A; sh:xone (ex:L1 ex:L2). ex:L1 sh:node ex:L. ex:L2 sh:node ex:L.',
    'ex:S11 sh:targetClass ex:B; sh:property [sh:path ex:p; sh:qualifiedValueShape [sh:node ex:N]; sh:qualifiedMinCount 1], [sh:path ex:p; sh:qualifiedValueShape ex:N; sh:qualifiedMaxCount 0].',
    // Two property shapes on one path that share their nested property shapes, two levels deep.
    'ex:S14 sh:targetClass ex:A; sh:property ex:PN; sh:node [sh:property ex:PN].',
    'ex:S15 sh:targetClass ex:B; sh:node ex:K. ex:K sh:property ex:PN. ex:S16 sh:targetClass ex:B; sh:property ex:PN.',
    'ex:S13 sh:targetClass ex:C; sh:property ex:E1, ex:E2. ex:E1 sh:path ex:p; sh:property ex:F1, ex:F2. ex:E2 sh:path ex:p; sh:property ex:F1, ex:F2. ex:F1 sh:path ex:p; sh:property ex:G1, ex:G2. ex:F2 sh:path ex:p; sh:property ex:G1, ex:G2. ex:G1 sh:path ex:q; sh:minCount 1. ex:G2 sh:path ex:r; sh:node ex:M.',
  ];

  it('are those of SHACL Core, each distinct result once, in one run for all shapes and in a run for each', async () => {
    let compared = 0,
      invalid = 0,
      copies = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const next = random(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      const shapes = new Set(
        Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(SHAPES)),
      );
      const data = Array.from({ length: 4 + Math.floor(next() * 14) }, () => {
        const kind = next(),
          subject = 'ex:' + pick(NODES);
        if (kind < 0.3) return `${subject} a ex:${pick(['A', 'B', 'C'])}.`;
        if (kind < 0.5) return `${subject} ex:q ${next() < 0.5 ? '"x"' : 'ex:' + pick(NODES)}.`;
        return `${subject} ex:${pick(['p', 'p', 'r'])} ex:${pick(NODES)}.`;
      });
      const triples = [...parse(NESTED + [...shapes].join(' ')), ...parse(data.join(' '), 1000)];
      const shacl = await report(triples, 'shacl');
      const full = await report(triples, 'full');
      const perShape = await report(triples, 'per shape');
      expect({ seed, error: full.error, perShape: perShape.error }).toEqual({
        seed,
        error: shacl.error,
        perShape: shacl.error,
      });
      if (shacl.error) continue;
      compared++;
      if (!shacl.result!.valid) invalid++;
      expect({ seed, full: distinct(full), perShape: results(perShape) }).toEqual({
        seed,
        full: distinct(shacl),
        perShape: results(full),
      });
      if (results(shacl).length > distinct(shacl).length) copies++;
    }
    expect(compared).toBe(1500);
    expect(invalid).toBeGreaterThan(500);
    expect(copies).toBeGreaterThan(50);
  }, 120_000);

  // The worker replaces the engine's Shape.prototype.validate and its constraints that validate a
  // value against shapes, and checkShapes refuses the shapes that would make a validation of a shape
  // wait for itself, by those constraints. A validation's verdict is that of the engine's report
  // (Report.js), and a result's details are where the engine's results keep them (Result.js). An
  // update of the engine that changes one of these files has to be looked at again; the contexts are
  // Context.js, which report-contract.spec.ts holds to its hash.
  it('replaces a method of the engine that is as it was when it was replaced', () => {
    const hash = (file: string) =>
      createHash('sha256')
        .update(readFileSync(join(process.cwd(), 'node_modules/shacl-engine', file), 'utf8'))
        .digest('hex');
    expect(
      Object.fromEntries(
        [
          'Validator.js',
          'lib/Shape.js',
          'lib/ShapeValidator.js',
          'lib/Report.js',
          'lib/Result.js',
          'lib/validations/shape.js',
          'lib/validations/logical.js',
        ].map((file) => [file, hash(file)]),
      ),
    ).toEqual({
      'Validator.js': '0c87b9c73794fe78e8be693a5f791e3360189de37cc76eeb6133172717aa1f4f',
      'lib/Shape.js': '68c2d9fdde0389ab3e93254e1907945c7a006c118a2a7142b1c9736d87fadc67',
      'lib/ShapeValidator.js': '826dc1c14225e9da4456876e1e30fd6470144174f2fde51309e5a72009bd9ef2',
      'lib/Report.js': '14c70b76105e3922e9da57f41e3b9b639696d61399a92a75d8f35d11846d4ec7',
      'lib/Result.js': '874da768eede8fef19a020df82f3601df5f3675839b56b28ee6ec45eb3982912',
      'lib/validations/shape.js':
        'e3f7c4cf2a3dc27f06567c24e7169e02691a065977a6bb484cc94899b1b03ada',
      'lib/validations/logical.js':
        '641f692cf2c418e07a7de74a55738e5e96ad9c925ebcb627b2d7c2396a8e9fb3',
    });
  });
});

describe('the results that a validation hands on', () => {
  async function run(triples: CoreTriple[], focus?: string, maxResults = 1000) {
    let response: WorkerResponse | undefined;
    await validate(
      {
        triples,
        explicitShapes: undefined,
        subject: undefined,
        inspect: false,
        focus: focus ? [{ type: 'iri', value: EX + focus }] : undefined,
        maxResults,
        maxPathEdges: 2_000_000,
      },
      (answer) => (response = answer),
    );
    return response!;
  }

  // A shape that nested shapes reach along many routes: at each level two property shapes on one
  // path, each with the next level's two as its property shapes, 2^depth routes to the last level.
  // Each route gives the same four results, which the report has once.
  it.each([12, 30])('of a shape that nested shapes reach along 2^%i routes', async (depth) => {
    let shapes = 'ex:A sh:targetNode ex:x; sh:property ex:B0a, ex:B0b. ';
    for (let level = 0; level < depth; level++)
      for (const x of ['a', 'b'])
        shapes += `ex:B${level}${x} sh:path ex:p; sh:property ex:B${level + 1}a, ex:B${level + 1}b. `;
    for (const x of ['a', 'b'])
      shapes += `ex:B${depth}${x} sh:path ex:p; sh:minCount 2; sh:class ex:C. `;
    const response = await run(parse(shapes + 'ex:x ex:p ex:x.'), undefined, 100_000);
    expect(
      response.result!.errors.map((error) => `${error.code} ${error.sourceShape}`).sort(),
    ).toEqual(
      ['a', 'b']
        .flatMap((x) => [
          `ClassMismatch ${EX}B${depth}${x}`,
          `MinCountViolation ${EX}B${depth}${x}`,
        ])
        .sort(),
    );
    expect(response.result!.truncated).toBeUndefined();
  });

  // More results than a function call takes arguments (about 125,000 with the stack of this
  // process), in one run for all shapes and in a run for a focus node, as an incremental validation
  // runs.
  it.each([
    ['all shapes', undefined],
    ['a focus node', 'x'],
  ])(
    'when there are more of them than a call takes arguments: %s',
    async (_case, focus) => {
      const shape = parse(
        'ex:S sh:targetNode ex:x; sh:property [sh:path ex:p; sh:datatype <http://www.w3.org/2001/XMLSchema#integer>].',
      );
      const values = Array.from(
        { length: 130_000 },
        (_, i): CoreTriple => ({
          id: String(shape.length + i + 1),
          subject: { type: 'iri', value: EX + 'x' },
          predicate: { type: 'iri', value: EX + 'p' },
          object: {
            type: 'literal',
            value: 'v' + i,
            datatype: 'http://www.w3.org/2001/XMLSchema#string',
          },
        }),
      );
      const response = await run([...shape, ...values], focus);
      expect(response.error).toBeUndefined();
      expect(response.result).toMatchObject({ valid: false, truncated: true });
      expect(response.result!.errors).toHaveLength(1000);
    },
    30_000,
  );
});
