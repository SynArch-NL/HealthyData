import { Parser, type Term as N3Term } from 'n3';
import { afterAll, describe, expect, it } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import type { ShapeValidationResult } from '../../src/validation/shacl/validation.types';
import { PathList } from '../../src/validation/shacl/worker/engine';
import type { WorkerResponse } from '../../src/validation/shacl/worker/protocol';
import { validate } from '../../src/validation/shacl/worker/validate';
import { testConfig } from '../test-config.helper';

// The time of a validation on large or deep data (#281): the dataset of a pointer is worked out
// once, so that many values of one focus node take time linear in their number.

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
