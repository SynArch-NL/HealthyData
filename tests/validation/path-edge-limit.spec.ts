import type { ChildProcess } from 'node:child_process';
import { Logger } from '@nestjs/common';
import { Parser, type Term as N3Term } from 'n3';
import { afterAll, describe, expect, it, vi } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { RDF_FIRST, RDF_NIL, RDF_REST } from '../../src/validation/shacl/shacl.constants';
import type { ShapeValidationResult } from '../../src/validation/shacl/validation.types';
import { PathList } from '../../src/validation/shacl/worker/engine';
import type { WorkerResponse } from '../../src/validation/shacl/worker/protocol';
import { validate } from '../../src/validation/shacl/worker/validate';
import { testConfig } from '../test-config.helper';

// The time of a validation on large or deep data (#281): the dataset of a pointer is worked out
// once, so that many values of one focus node take time linear in their number, and
// SHACL_MAX_PATH_EDGES bounds the edges that the paths of one validation follow, summed over its
// shapes and focus nodes, which can grow with the square of the data.

const EX = 'https://path-edge-limit.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const prefixes = `@prefix ex: <${EX}>. @prefix sh: <${SH}>. `;

/** Turtle as HD stores it: blank nodes become IRIs. */
function parse(turtle: string): CoreTriple[] {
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
    id: String(index + 1),
    subject: term(q.subject),
    predicate: term(q.predicate),
    object: term(q.object),
  }));
}

/** `count` IRI values of ex:n0 under ex:p, and a literal value that violates sh:nodeKind. */
const values = (count: number) =>
  Array.from({ length: count }, (_, i) => `ex:n0 ex:p ex:v${i}.`).join(' ') + ' ex:n0 ex:p "end".';
const VALUES_SHAPE =
  'ex:S a sh:NodeShape; sh:targetNode ex:n0; sh:property [sh:path ex:p; sh:nodeKind sh:IRI].';

/** The chain of the issue: `length` nodes of a class, each part of the next. */
const chain = (length: number) =>
  'ex:S a sh:NodeShape; sh:targetClass ex:C; sh:property [sh:path [sh:oneOrMorePath ex:partOf]; sh:nodeKind sh:IRI]. ' +
  Array.from({ length }, (_, i) => `ex:n${i} a ex:C; ex:partOf ex:n${i + 1}.`).join(' ');

const services: CoreValidationService[] = [];
function service(env: Record<string, string> = {}) {
  const created = new CoreValidationService(
    {} as CoreDatasetRepository,
    {} as DatabaseService,
    testConfig(env),
  );
  services.push(created);
  return created;
}
afterAll(async () => {
  for (const each of services) await each.onModuleDestroy();
});

/** The validation process of a service. */
const workerOf = (validator: CoreValidationService) =>
  (validator as unknown as { worker: ChildProcess | undefined }).worker;

/** One validation, with its time in seconds, after a first one has started the worker. */
async function timed(
  validator: CoreValidationService,
  triples: CoreTriple[],
): Promise<{ result?: ShapeValidationResult; error?: unknown; seconds: number }> {
  await validator.validate(parse('ex:Warm sh:targetNode ex:warm.'));
  const started = performance.now();
  const outcome = await validator.validate(triples).then(
    (result) => ({ result }),
    (error: unknown) => ({ error }),
  );
  return { ...outcome, seconds: (performance.now() - started) / 1000 };
}

const WORK_LIMIT = {
  status: 503,
  response: {
    code: 'ValidationWorkLimit',
    message: 'SHACL path edge limit exceeded',
    retryable: false,
  },
};

describe('the dataset of a pointer', () => {
  // The engine asks the pointer of a property shape's values for its dataset once for each value
  // (its node()), and grapoi works it out from all the paths of the pointer each time. Counted
  // here: the paths that grapoi reads for it, in a validation in this process.
  it('is worked out once for each pointer, not once for each value', async () => {
    const prototype = PathList.prototype as object;
    const own = Object.getOwnPropertyDescriptor(prototype, 'datasets')!;
    let read = 0;
    Object.defineProperty(prototype, 'datasets', {
      ...own,
      get(this: { ptrs: readonly unknown[] }) {
        read += this.ptrs.length;
        return own.get!.call(this);
      },
    });
    let response: WorkerResponse | undefined;
    try {
      await validate(
        {
          triples: parse(`${VALUES_SHAPE} ${values(2000)}`),
          explicitShapes: undefined,
          subject: undefined,
          inspect: false,
          focus: undefined,
          maxResults: 1000,
          maxPathEdges: Number.MAX_SAFE_INTEGER,
          maxShapeVisits: Number.MAX_SAFE_INTEGER,
          maxBuiltResults: Number.MAX_SAFE_INTEGER,
        },
        (answer) => (response = answer),
      );
    } finally {
      Object.defineProperty(prototype, 'datasets', own);
    }
    expect(response?.result?.errors).toEqual([
      expect.objectContaining({ code: 'NodeKindMismatch', actualNodeKind: 'literal' }),
    ]);
    // Measured: 2,007 for the 2,001 values; once for each value, 4,006,013.
    expect(read).toBeLessThan(20 * 2001);
  });

  // Measured, in the worker's validation function: 20,000 values took 7.0 s before, 0.26 s with
  // the dataset worked out once, and 40,000 values 26.6 s and 0.41 s. Through the service, with
  // the transfer to the worker, 40,000 values take under a second on a free machine.
  it.each([20_000, 40_000])(
    'validates %i values of one focus node under a predicate path in time linear in the values',
    async (count) => {
      const { result, seconds } = await timed(
        service({ SHACL_MUTATION_TIMEOUT_MS: '10000' }),
        parse(`${VALUES_SHAPE} ${values(count)}`),
      );
      expect(result?.errors).toEqual([
        expect.objectContaining({ code: 'NodeKindMismatch', actualNodeKind: 'literal' }),
      ]);
      expect(seconds).toBeLessThan(3);
    },
    30_000,
  );
});

describe('the bound on the edges that the paths of one validation follow', () => {
  it('defaults to 2,000,000 and takes no bound below 1', () => {
    expect(testConfig().SHACL_MAX_PATH_EDGES).toBe(2_000_000);
    expect(testConfig({ SHACL_MAX_PATH_EDGES: '1' }).SHACL_MAX_PATH_EDGES).toBe(1);
    expect(() => testConfig({ SHACL_MAX_PATH_EDGES: '0' })).toThrow('SHACL_MAX_PATH_EDGES');
  });

  // A validation counts each edge that a step follows: here one for each value of ex:n0, once
  // the validator of the shape is compiled (compiling it follows the shape's own five edges).
  it('passes a validation whose paths follow as many edges as the bound, and ends one with one more', async () => {
    const validator = service({ SHACL_MAX_PATH_EDGES: '100' });
    const shape = parse(VALUES_SHAPE);
    const items = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        parse(`ex:n0 ex:p ex:v${i}.`).map((triple) => ({ ...triple, id: `v${i}` })),
      ).flat();
    await expect(validator.validate([...shape, ...items(95)])).resolves.toMatchObject({
      valid: true,
    });
    await expect(validator.validate([...shape, ...items(100)])).resolves.toMatchObject({
      valid: true,
    });
    const worker = workerOf(validator);
    const warn = vi.spyOn(Logger.prototype, 'warn');
    await expect(validator.validate([...shape, ...items(101)])).rejects.toMatchObject(WORK_LIMIT);
    expect(warn).toHaveBeenCalledWith(
      'SHACL validation exceeded its path edge limit of 100 (SHACL_MAX_PATH_EDGES); the worker ended it',
    );
    warn.mockRestore();
    // The worker ends the validation itself and goes on: the next starts from its own bound, and
    // compiles the shape again, as after any validation that ends with an error.
    await expect(validator.validate([...shape, ...items(96)])).rejects.toMatchObject(WORK_LIMIT);
    await expect(validator.validate([...shape, ...items(95)])).resolves.toMatchObject({
      valid: true,
    });
    expect(workerOf(validator)).toBe(worker);
  });

  // The engine validates the members of sh:or side by side: those that it started beside the step
  // that ended the validation fail at their next step, and the worker goes on.
  it('ends a validation over the bound inside nested shapes, and keeps its worker', async () => {
    const validator = service({ SHACL_MAX_PATH_EDGES: '500' });
    const data = Array.from(
      { length: 300 },
      (_, i) => `ex:n0 ex:p ex:v${i}. ex:v${i} ex:q ex:w${i}a, ex:w${i}b, ex:w${i}c.`,
    ).join(' ');
    const nested = 'ex:N sh:property [sh:path ex:q; sh:nodeKind sh:IRI].';
    await validator.validate(parse('ex:Warm sh:targetNode ex:warm.'));
    const worker = workerOf(validator);
    for (const parameter of ['sh:node ex:N', 'sh:not ex:N', 'sh:or (ex:N ex:N)'])
      await expect(
        validator.validate(
          parse(
            `ex:S a sh:NodeShape; sh:targetNode ex:n0; sh:property [sh:path ex:p; ${parameter}]. ${nested} ${data}`,
          ),
        ),
        parameter,
      ).rejects.toMatchObject(WORK_LIMIT);
    await expect(validator.validate(parse(`${VALUES_SHAPE} ${values(10)}`))).resolves.toMatchObject(
      { valid: false },
    );
    expect(workerOf(validator)).toBe(worker);
  });

  it('validates the same shapes again after a validation over the bound', async () => {
    // The shapes have IRIs, as HD stores them, so that the worker sees the same shapes again.
    const validator = service({ SHACL_MAX_PATH_EDGES: '500' });
    const list = (node: string, first: string, rest: string) =>
      `${node} <${RDF_FIRST}> ${first}; <${RDF_REST}> ${rest}.`;
    const shapes =
      'ex:S a sh:NodeShape; sh:targetNode ex:n0; sh:property ex:PS. ex:PS sh:path ex:p; sh:or ex:L1. ' +
      `${list('ex:L1', 'ex:N', 'ex:L2')} ${list('ex:L2', 'ex:M', `<${RDF_NIL}>`)} ` +
      'ex:N sh:property ex:PN. ex:PN sh:path ex:q; sh:nodeKind sh:IRI. ' +
      'ex:M sh:property ex:PM. ex:PM sh:path ex:r; sh:minCount 1.';
    const many = Array.from({ length: 600 }, (_, i) => `ex:v0 ex:q ex:w${i}.`).join(' ');
    await expect(
      validator.validate(parse(`${shapes} ex:n0 ex:p ex:v0. ${many}`)),
    ).rejects.toMatchObject(WORK_LIMIT);
    for (const value of ['ex:w0', '"literal"'])
      await expect(
        validator.validate(parse(`${shapes} ex:n0 ex:p ex:v0. ex:v0 ex:q ${value}.`)),
        value,
      ).resolves.toMatchObject({ valid: value === 'ex:w0' });
  });

  // The chain of 4,000 nodes of the issue: each node is a focus node whose path reaches the rest of
  // the chain, 8,002,000 edges in all; the whole validation takes about a minute (60.8 s).
  it('ends a validation over the bound with 503 ValidationWorkLimit within a fraction of its time limit', async () => {
    const { error, seconds } = await timed(
      service({ SHACL_MAX_PATH_EDGES: '20000' }),
      parse(chain(4000)),
    );
    expect(error).toMatchObject(WORK_LIMIT);
    // Measured: about 0.2 s, against the time limit of 30 s.
    expect(seconds).toBeLessThan(3);
  }, 30_000);

  // Not only repetition paths: a sequence through one node with many edges gives each focus node
  // all of them, and an inverse path or a target counts the same way.
  it('counts the edges of every step: a sequence, an inverse path and the targets', async () => {
    const validator = service({ SHACL_MAX_PATH_EDGES: '1000' });
    const hub = (count: number) =>
      Array.from(
        { length: count },
        (_, i) => `ex:f${i} a ex:C; ex:a ex:hub. ex:hub ex:b ex:v${i}.`,
      ).join(' ');
    // 30 focus nodes with 30 values each: 900 edges of the last step.
    const sequence = (count: number) =>
      `ex:S a sh:NodeShape; sh:targetClass ex:C; sh:property [sh:path (ex:a ex:b); sh:nodeKind sh:IRI]. ${hub(count)}`;
    await expect(validator.validate(parse(sequence(30)))).resolves.toMatchObject({ valid: true });
    await expect(validator.validate(parse(sequence(40)))).rejects.toMatchObject(WORK_LIMIT);
    // The 1,200 values of ^ex:a from ex:hub, and the 1,200 targets of sh:targetSubjectsOf.
    const inverse = `ex:S a sh:NodeShape; sh:targetNode ex:hub; sh:property [sh:path [sh:inversePath ex:a]; sh:nodeKind sh:IRI]. ${hub(1200)}`;
    await expect(validator.validate(parse(inverse))).rejects.toMatchObject(WORK_LIMIT);
    const targets = `ex:S a sh:NodeShape; sh:targetSubjectsOf ex:a; sh:nodeKind sh:IRI. ${hub(1200)}`;
    await expect(validator.validate(parse(targets))).rejects.toMatchObject(WORK_LIMIT);
  });

  // A repetition step counts every edge of its walk, also one to a node it has reached already:
  // from ex:n0, 30 nodes that each have an edge to all 30 reach 30 nodes over 900 edges.
  it('counts every edge of a repetition walk, not only the nodes it reaches', async () => {
    const nodes = Array.from({ length: 30 }, (_, i) => `ex:n${i}`);
    const complete = nodes.map((node) => `${node} ex:p ${nodes.join(', ')}.`).join(' ');
    const triples = parse(
      `ex:S a sh:NodeShape; sh:targetNode ex:n0; sh:property [sh:path [sh:zeroOrMorePath ex:p]; sh:nodeKind sh:IRI]. ${complete}`,
    );
    await expect(
      service({ SHACL_MAX_PATH_EDGES: '1000' }).validate(triples),
    ).resolves.toMatchObject({ valid: true });
    await expect(service({ SHACL_MAX_PATH_EDGES: '500' }).validate(triples)).rejects.toMatchObject(
      WORK_LIMIT,
    );
  });

  // The default ends the chain of the issue before the time limit: measured, after about 16 s on
  // a free machine, against a minute for the whole validation. The time limit is raised here, so
  // that a loaded machine answers by the bound too.
  it('ends the chain of 4,000 nodes of the issue with the default bound', async () => {
    const { error } = await timed(
      service({ SHACL_MUTATION_TIMEOUT_MS: '120000' }),
      parse(chain(4000)),
    );
    expect(error).toMatchObject(WORK_LIMIT);
  }, 150_000);
});
