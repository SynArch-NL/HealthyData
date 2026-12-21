import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Parser, type Term as N3Term } from 'n3';
import { afterAll, describe, expect, it } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import {
  engineStep,
  factory,
  identifyContexts,
  PathList,
  replaceStep,
  type StepPtr,
  type Term,
} from '../../src/validation/shacl/worker/engine';
import { takeStep } from '../../src/validation/shacl/worker/paths';
import type { WorkerResponse } from '../../src/validation/shacl/worker/protocol';
import { contextId } from '../../src/validation/shacl/worker/report';
import { validate } from '../../src/validation/shacl/worker/validate';
import { testConfig } from '../test-config.helper';

// HD evaluates sh:zeroOrMorePath and sh:oneOrMorePath itself, in the validation worker (#194):
// grapoi, through which the engine follows a path, took time exponential in the diamonds of the data
// and quadratic in the length of a chain. Its values must stay those of grapoi, and its reports at
// least as close to SHACL Core as those of grapoi's evaluation.

const EX = 'https://repetition.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <${SH}>. @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>. `;

/** Turtle as HD stores it: blank nodes become IRIs. */
function parse(turtle: string, firstId = 1): CoreTriple[] {
  const term = (value: N3Term) =>
    value.termType === 'Literal'
      ? {
          type: 'literal' as const,
          value: value.value,
          ...(value.language ? { language: value.language } : { datatype: value.datatype.value }),
        }
      : {
          type: 'iri' as const,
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

/** `count` diamonds: from each ex:n<i> two edges to ex:a<i> and ex:b<i>, and from both to ex:n<i+1>. */
const diamonds = (count: number) =>
  Array.from(
    { length: count },
    (_, i) =>
      `ex:n${i} ex:p ex:a${i}, ex:b${i}. ex:a${i} ex:p ex:n${i + 1}. ex:b${i} ex:p ex:n${i + 1}.`,
  ).join(' ');
const chain = (length: number) =>
  Array.from({ length }, (_, i) => `ex:n${i} ex:p ex:n${i + 1}.`).join(' ');

const service = new CoreValidationService(
  {} as CoreDatasetRepository,
  {} as DatabaseService,
  // Without HD's evaluation, the diamonds take hours: the time limit makes such a run fail.
  testConfig({ SHACL_MUTATION_TIMEOUT_MS: '10000' }),
);
afterAll(async () => service.onModuleDestroy());

const LONG = `https://example.org/${'q'.repeat(1_000_000)}`;

describe('a repetition path', () => {
  // The shape and the data of the issue, with a literal at the far end, which only a walk that
  // reaches the end finds. Measured: the chains take 0.3 to 0.5 s on a free machine, about 0.2 s of
  // it for the transfer and the dataset, and up to 1.4 s on four loaded cores; the other cases take
  // less than 0.2 s. grapoi's step takes 63.5 s for a chain, past the time limit of 10 s; a step
  // without its pointer of one dataset 8 s, and one without its set of followed nodes passes the
  // time limit on the node that 3,000 routes reach.
  it.each([
    ['20 diamonds', `${diamonds(20)} ex:n20 ex:p "end".`, '[sh:zeroOrMorePath ex:p]'],
    [
      'a chain of 20,000 nodes',
      `${chain(20_000)} ex:n20000 ex:p "end".`,
      '[sh:zeroOrMorePath ex:p]',
    ],
    ['20 diamonds, one or more', `${diamonds(20)} ex:n20 ex:p "end".`, '[sh:oneOrMorePath ex:p]'],
    [
      'a chain of 20,000 nodes, one or more',
      `${chain(20_000)} ex:n20000 ex:p "end".`,
      '[sh:oneOrMorePath ex:p]',
    ],
    // The step follows a node once for all paths of the pointer that are at it.
    [
      'a node that 3,000 routes reach, with 3,000 edges',
      Array.from(
        { length: 3000 },
        (_, i) => `ex:n0 ex:a ex:m${i}. ex:m${i} ex:b ex:hub. ex:hub ex:p ex:t${i}.`,
      ).join(' ') + ' ex:hub ex:p "end".',
      '(ex:a ex:b [sh:zeroOrMorePath ex:p])',
    ],
    // The mark of the step hashes each term once: the 3,000 paths of the pointer share the edge of
    // a predicate of 1,000,000 characters. A mark of the terms' full texts repeated it 3,000 times,
    // and one that hashed it for each path took 9 s.
    [
      'a sequence whose 3,000 branches share an edge of a long predicate',
      `ex:n0 <${LONG}> ex:m. ` +
        Array.from({ length: 3000 }, (_, i) => `ex:m ex:r ex:b${i}.`).join(' ') +
        ' ex:b2999 ex:p "end".',
      `(<${LONG}> ex:r [sh:zeroOrMorePath ex:p])`,
    ],
  ])(
    'validates %s in time linear in the data it reaches',
    async (_case, data, path) => {
      const triples = parse(
        `ex:S a sh:NodeShape; sh:targetNode ex:n0; sh:property [sh:path ${path}; sh:nodeKind sh:IRI]. ${data}`,
      );
      // The process is started before the time is taken.
      await service.validate(
        parse('ex:S a sh:NodeShape; sh:targetNode ex:n0; sh:nodeKind sh:IRI.'),
      );
      const started = performance.now();
      const result = await service.validate(triples);
      const seconds = (performance.now() - started) / 1000;
      expect(result.errors).toEqual([
        expect.objectContaining({ code: 'NodeKindMismatch', actualNodeKind: 'literal' }),
      ]);
      expect(seconds).toBeLessThan(3);
    },
    30_000,
  );

  it('gives the values SHACL defines: the focus node for zero or more, only through a cycle for one or more', async () => {
    // Every value violates the nested shape, so the report names each value as a focus node.
    const valuesOf = async (path: string, data: string) => {
      const result = await service.validate(
        parse(
          `ex:S a sh:NodeShape; sh:targetNode ex:x; sh:property [sh:path ${path}; sh:node ex:N]. ex:N sh:class ex:C. ${data}`,
        ),
      );
      return result.errors.flatMap((error) => error.details!.map((d) => d.focusNode)).sort();
    };
    const line = 'ex:x ex:p ex:a. ex:a ex:p ex:b. ex:b ex:q ex:c.';
    const cycle = 'ex:x ex:p ex:a. ex:a ex:p ex:b. ex:b ex:p ex:x.';
    expect(await valuesOf('[sh:zeroOrMorePath ex:p]', line)).toEqual([
      `${EX}a`,
      `${EX}b`,
      `${EX}x`,
    ]);
    expect(await valuesOf('[sh:oneOrMorePath ex:p]', line)).toEqual([`${EX}a`, `${EX}b`]);
    expect(await valuesOf('[sh:oneOrMorePath ex:p]', cycle)).toEqual([
      `${EX}a`,
      `${EX}b`,
      `${EX}x`,
    ]);
    // In a sequence, before and after another step, with a diamond.
    const diamond =
      'ex:x ex:q ex:m. ex:m ex:p ex:a, ex:b. ex:a ex:p ex:z. ex:b ex:p ex:z. ex:z ex:r ex:e.';
    expect(await valuesOf('(ex:q [sh:oneOrMorePath ex:p])', diamond)).toEqual([
      `${EX}a`,
      `${EX}b`,
      `${EX}z`,
    ]);
    expect(await valuesOf('(ex:q [sh:zeroOrMorePath ex:p] ex:r)', diamond)).toEqual([`${EX}e`]);
    // A count is of the values, each once, also of those that several routes reach: the four
    // ex:n<i> and the six ex:a<i> and ex:b<i> of three diamonds.
    const count = await service.validate(
      parse(
        `ex:S a sh:NodeShape; sh:targetNode ex:n0; sh:property [sh:path [sh:zeroOrMorePath ex:p]; sh:maxCount 2]. ${diamonds(3)}`,
      ),
    );
    expect(count.errors.map((error) => error.actualCount)).toEqual([10]);
    // A value is a term: a literal of another datatype or language is another value.
    const terms = await service.validate(
      parse(
        `ex:S a sh:NodeShape; sh:targetNode ex:x; sh:property [sh:path [sh:oneOrMorePath ex:p]; sh:maxCount 1]. ex:x ex:p "1", "1"^^<http://www.w3.org/2001/XMLSchema#integer>, "a"@en, "a"@de.`,
      ),
    );
    expect(terms.errors.map((error) => error.actualCount)).toEqual([4]);
  });

  // The engine resolves subclasses with a zero-or-more step from the object to the subject.
  it('resolves 20 diamonds of subclasses for sh:class', async () => {
    const classes = Array.from(
      { length: 20 },
      (_, i) =>
        `ex:A${i} rdfs:subClassOf ex:L${i}, ex:R${i}. ex:L${i} rdfs:subClassOf ex:A${i + 1}. ex:R${i} rdfs:subClassOf ex:A${i + 1}.`,
    ).join(' ');
    const result = await service.validate(
      parse(
        `ex:S a sh:NodeShape; sh:targetNode ex:x, ex:y; sh:class ex:A20. ${classes} ex:x a ex:A0. ex:y a ex:B.`,
      ),
    );
    expect(result.errors.map((error) => error.focusNode)).toEqual([`${EX}y`]);
  });
});

describe('the step of a repetition path', () => {
  const keyOf = (term: Term | null) =>
    term === null ? 'null' : JSON.stringify([term.termType, term.value, term.language || '']);

  // A path of grapoi for each route it finds; HD's step one for each node, and each path of the
  // pointer of a zero-or-more step.
  it('reaches the nodes that grapoi reaches, once each, on random graphs', () => {
    const p = factory.namedNode(EX + 'p'),
      q = factory.namedNode(EX + 'q');
    let withDuplicates = 0;
    for (let seed = 1; seed <= 5000; seed++) {
      const next = random(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      const nodes = Array.from({ length: 2 + Math.floor(next() * 6) }, (_, i) =>
        factory.namedNode(`${EX}n${i}`),
      );
      const dataset = factory.dataset(
        Array.from({ length: Math.floor(next() * 14) }, () =>
          factory.quad(
            pick(nodes),
            pick([p, q]),
            next() < 0.1 ? factory.literal(pick(['l', 'm'])) : pick(nodes),
          ),
        ),
      );
      // A pointer at one to three nodes, and sometimes at the nodes one step on: several paths at
      // one node.
      let pointer = new PathList({ dataset, factory }).node(
        Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(nodes)),
      ) as StepPtr;
      if (next() < 0.4)
        pointer = engineStep.call(pointer, {
          quantifier: 'one',
          start: 'subject',
          end: 'object',
          predicates: [pick([p, q])],
        });
      const step = {
        quantifier: next() < 0.5 ? 'zeroOrMore' : 'oneOrMore',
        ...(next() < 0.3
          ? { start: 'object', end: 'subject' }
          : { start: 'subject', end: 'object' }),
        predicates: next() < 0.2 ? [p, q] : [pick([p, q])],
      };
      const grapoi = engineStep.call(pointer, step).terms.map(keyOf);
      const hd = takeStep.call(pointer, step, engineStep).terms.map(keyOf);
      expect({ seed, nodes: [...new Set(hd)].sort() }).toEqual({
        seed,
        nodes: [...new Set(grapoi)].sort(),
      });
      const own = step.quantifier === 'zeroOrMore' ? pointer.ptrs.length : 0;
      expect(hd.length, `seed ${seed}`).toBeLessThanOrEqual(new Set(hd).size + own);
      if (grapoi.length > new Set(grapoi).size) withDuplicates++;
    }
    expect(withDuplicates).toBeGreaterThan(500);
  });

  it('ends the validation on a repetition step of another form', () => {
    const pointer = new PathList({ dataset: factory.dataset([]), factory }).node([
      factory.namedNode(EX + 'x'),
    ]) as StepPtr;
    const step = { quantifier: 'zeroOrMore', start: 'subject', end: 'object', predicates: [] };
    expect(takeStep.call(pointer, step, engineStep).terms).toHaveLength(1);
    for (const other of [
      { ...step, graphs: [null] },
      { ...step, start: 'predicate' },
      { ...step, predicates: undefined },
    ])
      expect(() => takeStep.call(pointer, other, engineStep)).toThrow(
        'A repetition step that HD does not evaluate',
      );
  });

  // The worker replaces grapoi's step of a pointer, follows its paths and edges, and mirrors the
  // repetition steps of its Processor; it gives the steps that the engine makes. An update of grapoi
  // or the engine that changes one of these files has to be looked at again.
  it('replaces a step of grapoi that is as it was when it was replaced', () => {
    const hash = (file: string) =>
      createHash('sha256')
        .update(readFileSync(join(process.cwd(), 'node_modules', file), 'utf8'))
        .digest('hex');
    expect(
      Object.fromEntries(
        [
          'grapoi/PathList.js',
          'grapoi/Path.js',
          'grapoi/Edge.js',
          'grapoi/Processor.js',
          'shacl-engine/lib/parsePath.js',
          'shacl-engine/lib/resolveClasses.js',
        ].map((file) => [file, hash(file)]),
      ),
    ).toEqual({
      'grapoi/PathList.js': '9982f890f2bcca20c731a4f5fbeae686923a2f260b7fb9a1baf3354f6096a52b',
      'grapoi/Path.js': '3ef275566233a91c67333fbef71b285a07f357389a537993415f33b063fd88c8',
      'grapoi/Edge.js': '620f4759d899c0bada09723322416f44795290678d32ecb752a6d03fd8d43c97',
      'grapoi/Processor.js': '8b9cc0cc6b9b9af5d7be99562ccf5f7234b24810b8f9a33669156c39c659b590',
      'shacl-engine/lib/parsePath.js':
        '456acdd956221e22de834fc65953a4d35297e7c54535b24d140e8e0170e91400',
      'shacl-engine/lib/resolveClasses.js':
        '94614b400d0ea9a30921f27103dc112bfc65bcc33c919e2f6db2b9e0d58ec5f7',
    });
  });
});

describe('the reports with repetition paths', () => {
  /**
   * The worker's validation in this process: with grapoi's step, with HD's, or as SHACL Core has
   * it, with grapoi's step and without the engine's replays of nested validations (#102).
   */
  async function report(
    triples: CoreTriple[],
    mode: 'grapoi' | 'hd' | 'shacl',
  ): Promise<WorkerResponse> {
    replaceStep(
      mode !== 'hd'
        ? function (instruction, own) {
            return own.call(this, instruction);
          }
        : takeStep,
    );
    // A text of its own for each validation, so that the engine replays none.
    let validations = 0;
    if (mode === 'shacl') identifyContexts(() => String(validations++));
    const request = {
      triples,
      explicitShapes: undefined,
      subject: undefined,
      inspect: false,
      focus: undefined,
      maxResults: 1000,
      maxPathEdges: Number.MAX_SAFE_INTEGER,
    };
    let response: WorkerResponse | undefined;
    try {
      // A validator of its own for each run: the engine resolves the subclasses of sh:class and of
      // class targets once for a validator, with the step that is installed then.
      await validate({ ...request, triples: parse('ex:Other sh:targetNode ex:x.') }, () => {});
      await validate(request, (answer) => (response = answer));
    } finally {
      replaceStep(takeStep);
      identifyContexts(contextId);
    }
    return response!;
  }
  const results = (response: WorkerResponse) =>
    [...(response.result?.errors ?? []), ...(response.result?.warnings ?? [])]
      .map((result) => JSON.stringify(result))
      .sort();

  // A shape that fails only through a nested property shape, which the engine's cache replays as
  // conforming (#102): the shapes reach it by repetition paths, also beside another step.
  const N = 'ex:N a sh:NodeShape; sh:property [sh:path ex:q; sh:minCount 1]. ';
  const SHAPES = [
    'ex:S1 sh:targetClass ex:A; sh:property [sh:path [sh:zeroOrMorePath ex:p]; sh:class ex:B].',
    'ex:S2 sh:targetClass ex:A; sh:property [sh:path [sh:oneOrMorePath ex:p]; sh:node ex:N].',
    'ex:S3 sh:targetClass ex:A; sh:property [sh:path [sh:zeroOrMorePath ex:p]; sh:node ex:N; sh:severity sh:Warning].',
    'ex:S4 sh:targetClass ex:B; sh:property [sh:path (ex:r [sh:oneOrMorePath ex:p]); sh:maxCount 2].',
    'ex:S5 sh:targetClass ex:B; sh:property [sh:path ([sh:zeroOrMorePath ex:p] ex:r); sh:minCount 1; sh:nodeKind sh:IRI].',
    'ex:S6 sh:targetSubjectsOf ex:p; sh:property [sh:path ([sh:oneOrMorePath ex:p] [sh:zeroOrMorePath ex:r]); sh:node ex:N].',
    'ex:S7 sh:targetClass ex:A; sh:property [sh:path (ex:p ex:p); sh:node ex:N].',
    'ex:S8 sh:targetClass ex:C; sh:property [sh:path [sh:zeroOrMorePath ex:r]; sh:qualifiedValueShape [sh:class ex:B]; sh:qualifiedMinCount 2].',
    'ex:S9 sh:targetClass ex:A; sh:property [sh:path [sh:oneOrMorePath ex:p]; sh:or ([sh:class ex:B] [sh:property [sh:path ex:q; sh:minCount 1]])].',
    'ex:D rdfs:subClassOf ex:B. ex:E rdfs:subClassOf ex:D, ex:C. ex:F rdfs:subClassOf ex:E, ex:D. ex:S10 sh:targetClass ex:C; sh:property [sh:path [sh:zeroOrMorePath ex:p]; sh:class ex:B].',
    'ex:S11 sh:targetClass ex:B; sh:property [sh:path [sh:zeroOrMorePath ex:p]; sh:not [sh:class ex:A]].',
    'ex:S12 sh:targetClass ex:C; sh:property [sh:path [sh:oneOrMorePath ex:r]; sh:node ex:N]; sh:property [sh:path [sh:zeroOrMorePath ex:r]; sh:node ex:N].',
    'ex:S13 sh:targetClass ex:A; sh:property [sh:path [sh:oneOrMorePath ex:p]; sh:minCount 3; sh:maxCount 4].',
    // The step of ex:S3 from more paths than the focus node alone.
    'ex:S14 sh:targetClass ex:A; sh:property [sh:path ([sh:zeroOrOnePath ex:r] [sh:zeroOrMorePath ex:p]); sh:node ex:N].',
    // Where grapoi's evaluation replayed ex:N as conforming, sh:not and sh:xone had a wrong result.
    'ex:S15 sh:targetClass ex:A; sh:property [sh:path [sh:oneOrMorePath ex:p]; sh:not ex:N].',
    'ex:S16 sh:targetClass ex:A; sh:property [sh:path [sh:oneOrMorePath ex:p]; sh:xone (ex:N [sh:class ex:B])].',
  ];
  const NODES = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6'];

  it('are at least as close to SHACL Core as those of grapoi’s evaluation', async () => {
    let compared = 0,
      invalid = 0,
      more = 0,
      fewer = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const next = random(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      const shapes = new Set(
        Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(SHAPES)),
      );
      const data = Array.from({ length: 5 + Math.floor(next() * 20) }, () => {
        const kind = next(),
          subject = 'ex:' + pick(NODES);
        if (kind < 0.25) return `${subject} a ex:${pick(['A', 'B', 'C', 'D', 'E', 'F'])}.`;
        if (kind < 0.35) return `${subject} ex:q ${next() < 0.5 ? '"x"' : 'ex:' + pick(NODES)}.`;
        return `${subject} ex:${pick(['p', 'p', 'r'])} ex:${pick(NODES)}.`;
      });
      const triples = [...parse(N + [...shapes].join(' ')), ...parse(data.join(' '), 1000)];
      const grapoi = await report(triples, 'grapoi');
      const hd = await report(triples, 'hd');
      const shacl = await report(triples, 'shacl');
      if (grapoi.error) {
        expect({ seed, hd, shacl }).toEqual({ seed, hd: grapoi, shacl: grapoi });
        continue;
      }
      compared++;
      if (!grapoi.result!.valid) invalid++;
      // As multisets: a result of grapoi's report that HD's lacks is one that SHACL Core does not
      // have, and a result of HD's report that grapoi's lacks is one that SHACL Core has. Each
      // nested validation that HD's evaluation replays, grapoi's replayed as well.
      const without = (from: string[], other: string[]) => {
        const left = [...from];
        for (const result of other) {
          const index = left.indexOf(result);
          if (index >= 0) left.splice(index, 1);
        }
        return left;
      };
      const [g, h, s] = [results(grapoi), results(hd), results(shacl)];
      const lost = without(g, h),
        gained = without(h, g);
      expect({ seed, lost: without(lost, without(g, s)) }).toEqual({ seed, lost: [] });
      expect({ seed, gained: without(gained, without(s, g)) }).toEqual({ seed, gained: [] });
      // A result that differs is of a shape nested at a value that two steps reach.
      for (const result of [...lost, ...gained])
        expect(JSON.parse(result).constraintComponent, `seed ${seed}`).toMatch(
          /#(Node|Or|Not|Xone)ConstraintComponent$/,
        );
      if (gained.length) more++;
      if (lost.length) fewer++;
    }
    expect(compared).toBeGreaterThan(2000);
    expect(invalid).toBeGreaterThan(800);
    expect(more).toBeGreaterThan(20);
    expect(fewer).toBeGreaterThan(5);
  }, 120_000);

  // One of the cases above, by hand: ex:b lacks ex:q, so ex:N fails there, for both property shapes.
  // grapoi's evaluation validated ex:N at ex:b for the zero-or-more path, a warning, and replayed it
  // for the one-or-more path without the result of its nested property shape, so the violation was
  // missing and the data valid.
  it('reports a nested shape for each repetition path that reaches its value', async () => {
    const triples = parse(
      `${N} ${SHAPES[2]} ${SHAPES[1]} ex:a a ex:A; ex:p ex:b. ex:b ex:p ex:a. ex:a ex:q "x".`,
    );
    const nested = (response: WorkerResponse) =>
      [...response.result!.errors, ...response.result!.warnings!].map(
        (result) => `${result.severity?.slice(SH.length)} ${result.path} ${result.focusNode}`,
      );
    expect((await report(triples, 'grapoi')).result!.valid).toBe(true);
    const hd = await report(triples, 'hd');
    expect(hd.result!.valid).toBe(false);
    expect(nested(hd).sort()).toEqual(
      [`Violation <${EX}p>+ ${EX}a`, `Warning <${EX}p>* ${EX}a`].sort(),
    );
  });
});
