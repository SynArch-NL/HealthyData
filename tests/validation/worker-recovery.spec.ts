import { once } from 'node:events';
import type { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { parseEnv } from '../../src/validation/env.schema';

// After a timeout, a crash or an exit of the worker during a validation, HD answers 503 and the next
// validation runs in a new worker (#135). Each test validates again on the same service. A worker that stops
// between two validations is not covered: HD does not notice that one.

const EX = 'https://recovery.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const iri = (value: string) => ({ type: 'iri' as const, value });
const string = (value: string) => ({ type: 'literal' as const, value, datatype: 'http://www.w3.org/2001/XMLSchema#string' });
/** ex:a must match `pattern`; its only value is `value`. */
const dataset = (pattern: string, value: string): CoreTriple[] => ([
  [`${EX}S`, `${SH}targetNode`, iri(`${EX}a`)], [`${EX}S`, `${SH}property`, iri(`${EX}P`)],
  [`${EX}P`, `${SH}path`, iri(`${EX}p`)], [`${EX}P`, `${SH}pattern`, string(pattern)],
  [`${EX}a`, `${EX}p`, string(value)],
] as const).map(([subject, predicate, object], index) => ({ id: String(index + 1), subject: iri(subject), predicate: iri(predicate), object }));

const conforming = dataset('^a$', 'a');
const violating = dataset('^a$', 'b');
/** Never ends: the overlapping alternatives backtrack exponentially (ADR 0006); only the timeout bounds it. */
const endless = dataset('^(a|a)*$', 'a'.repeat(200) + 'b');

const services: CoreValidationService[] = [];
function engine(timeoutMs: number): CoreValidationService {
  const service = new CoreValidationService({} as CoreDatasetRepository, {} as DatabaseService, parseEnv({ DB_HOST: 'test', DB_NAME: 'test', DB_USER: 'test', DB_SSL_MODE: 'disable', TLS_MODE: 'off', AUTH_DISABLED: 'true', SHACL_MUTATION_TIMEOUT_MS: String(timeoutMs) }));
  services.push(service);
  return service;
}
afterEach(async () => {
  for (const service of services.splice(0)) await service.onModuleDestroy();
});

const workerOf = (service: CoreValidationService) => (service as unknown as { worker: Worker | undefined }).worker;
/** A worker has a thread ID of -1 once its thread has ended. */
const ended = (worker: Worker) => (worker.threadId === -1 ? Promise.resolve() : once(worker, 'exit'));

/** The service judges again, in a worker other than `previous`. */
async function expectToValidateAgain(service: CoreValidationService, previous: Worker): Promise<void> {
  expect(await service.validate(conforming)).toMatchObject({ valid: true, errors: [] });
  expect((await service.validate(violating)).errors).toEqual([expect.objectContaining({ code: 'PatternViolation', focusNode: `${EX}a` })]);
  expect(workerOf(service)).toBeDefined();
  expect(workerOf(service)).not.toBe(previous);
}

describe('the validation worker after a failure', () => {
  it('is stopped and replaced after a timeout, also for a validation that waited behind it', async () => {
    const service = engine(1500);
    expect((await service.validate(conforming)).valid).toBe(true);
    const first = workerOf(service)!;

    const timedOut = service.validate(endless);
    const waiting = service.validate(violating);
    await expect(timedOut).rejects.toMatchObject({ status: 503, response: { code: 'ValidationTimeout', retryable: false } });
    expect((await waiting).errors).toEqual([expect.objectContaining({ code: 'PatternViolation' })]);

    // The thread of the endless validation does not go on in the background.
    await ended(first);
    await expectToValidateAgain(service, first);
  });

  it('is replaced after it is stopped during a validation', async () => {
    const service = engine(30_000);
    expect((await service.validate(conforming)).valid).toBe(true);
    const first = workerOf(service)!;

    const interrupted = service.validate(endless);
    // Once the service's own queue has handed the validation to the worker.
    await new Promise((resolve) => setImmediate(resolve));
    const [refusal] = await Promise.allSettled([interrupted, first.terminate()]);
    expect(refusal).toMatchObject({ status: 'rejected', reason: { status: 503, response: { code: 'ValidationEngineFailure' } } });
    await expectToValidateAgain(service, first);
  });

  it('is replaced after it crashes during a validation', async () => {
    const service = engine(30_000);
    expect((await service.validate(conforming)).valid).toBe(true);
    const first = workerOf(service)!;

    // The worker's message handler cannot read null: the rejection that nothing handles ends the thread.
    first.postMessage(null);
    await expect(service.validate(endless)).rejects.toMatchObject({ status: 503, response: { code: 'ValidationEngineFailure' } });
    await ended(first);
    await expectToValidateAgain(service, first);
  });
});
