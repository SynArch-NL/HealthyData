import type { ChildProcess } from 'node:child_process';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { parseEnv } from '../../src/config/env.schema';

// After a timeout, a crash or an exit of the worker during a validation, HD answers 503 and the next
// validation runs in a new worker (#135). A worker that stops between two validations is replaced as well,
// before the next validation could wait for it (#216). The worker is a child process (ADR 0012).

const EX = 'https://recovery.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const iri = (value: string) => ({ type: 'iri' as const, value });
const string = (value: string) => ({
  type: 'literal' as const,
  value,
  datatype: 'http://www.w3.org/2001/XMLSchema#string',
});
/** ex:a must match `pattern`; its only value is `value`. */
const dataset = (pattern: string, value: string): CoreTriple[] =>
  (
    [
      [`${EX}S`, `${SH}targetNode`, iri(`${EX}a`)],
      [`${EX}S`, `${SH}property`, iri(`${EX}P`)],
      [`${EX}P`, `${SH}path`, iri(`${EX}p`)],
      [`${EX}P`, `${SH}pattern`, string(pattern)],
      [`${EX}a`, `${EX}p`, string(value)],
    ] as const
  ).map(([subject, predicate, object], index) => ({
    id: String(index + 1),
    subject: iri(subject),
    predicate: iri(predicate),
    object,
  }));

const conforming = dataset('^a$', 'a');
const violating = dataset('^a$', 'b');
/** Never ends: the overlapping alternatives backtrack exponentially (ADR 0006); only the timeout bounds it. */
const endless = dataset('^(a|a)*$', 'a'.repeat(200) + 'b');

const services: CoreValidationService[] = [];
function engine(timeoutMs: number): CoreValidationService {
  const service = new CoreValidationService(
    {} as CoreDatasetRepository,
    {} as DatabaseService,
    parseEnv({
      DB_HOST: 'test',
      DB_NAME: 'test',
      DB_USER: 'test',
      DB_SSL_MODE: 'disable',
      NODE_ENV: 'test',
      TLS_MODE: 'off',
      AUTH_DISABLED: 'true',
      SHACL_MUTATION_TIMEOUT_MS: String(timeoutMs),
    }),
  );
  services.push(service);
  return service;
}
afterEach(async () => {
  for (const service of services.splice(0)) await service.onModuleDestroy();
  vi.restoreAllMocks();
});

const workerOf = (service: CoreValidationService) =>
  (service as unknown as { worker: ChildProcess | undefined }).worker;
/** The worker's process has ended, and its output and channel are closed. */
const ended = (worker: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (worker.exitCode !== null || worker.signalCode !== null) resolve();
    // Not events.once, which rejects when the process emits an error first.
    else worker.once('close', () => resolve());
  });
/** Stops the worker from outside, as an operator or the system would. */
const stop = async (worker: ChildProcess) => {
  const closed = ended(worker);
  worker.kill('SIGTERM');
  await closed;
};

/** The service judges again, in a worker other than `previous`. */
async function expectToValidateAgain(
  service: CoreValidationService,
  previous: ChildProcess,
): Promise<void> {
  expect(await service.validate(conforming)).toMatchObject({ valid: true, errors: [] });
  expect((await service.validate(violating)).errors).toEqual([
    expect.objectContaining({ code: 'PatternViolation', focusNode: `${EX}a` }),
  ]);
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
    await expect(timedOut).rejects.toMatchObject({
      status: 503,
      response: { code: 'ValidationTimeout', retryable: false },
    });
    expect((await waiting).errors).toEqual([expect.objectContaining({ code: 'PatternViolation' })]);

    // The process of the endless validation does not go on in the background.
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
    const [refusal] = await Promise.allSettled([interrupted, stop(first)]);
    expect(refusal).toMatchObject({
      status: 'rejected',
      reason: { status: 503, response: { code: 'ValidationEngineFailure', retryable: true } },
    });
    await expectToValidateAgain(service, first);
  });

  it('is replaced after it crashes during a validation, which is logged once', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = engine(30_000);
    expect((await service.validate(conforming)).valid).toBe(true);
    const first = workerOf(service)!;

    // The worker's message handler cannot read null: the rejection that nothing handles ends the process.
    first.send(null as never);
    // A new process would crash the same way: not retryable.
    await expect(service.validate(endless)).rejects.toMatchObject({
      status: 503,
      response: { code: 'ValidationEngineFailure', retryable: false },
    });
    await ended(first);
    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(/^SHACL validation engine failure: TypeError: /)],
    ]);
    await expectToValidateAgain(service, first);
  });

  // Windows has no SIGSTOP or SIGCONT to hold the process and let it go on.
  it.skipIf(process.platform === 'win32')(
    'handles one message per turn, so that a crash ends it before the next validation runs',
    async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const service = engine(3000);
      expect((await service.validate(conforming)).valid).toBe(true);
      const first = workerOf(service)!;

      // Both messages wait in the channel until the process goes on, and arrive in one read. Handled
      // in the same turn, the endless validation would start before the crash of the first could end
      // the process, and the answer would be the time limit.
      first.kill('SIGSTOP');
      first.send(null as never);
      const next = service.validate(endless);
      await new Promise((resolve) => setTimeout(resolve, 200));
      first.kill('SIGCONT');
      await expect(next).rejects.toMatchObject({
        status: 503,
        response: { code: 'ValidationEngineFailure' },
      });
      await ended(first);
    },
  );
});

describe('the validation worker that ends between two validations', () => {
  // Far above what a validation takes: a service that waits for the ended worker runs into the test's own limit.
  const TIMEOUT_MS = 60_000;

  it('is replaced after it is stopped, and the log says so', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = engine(TIMEOUT_MS);
    expect((await service.validate(conforming)).valid).toBe(true);
    const first = workerOf(service)!;

    await stop(first);
    expect(workerOf(service)).toBeUndefined();
    await expectToValidateAgain(service, first);
    expect(warn.mock.calls).toEqual([
      ['SHACL validation worker ended between validations: signal SIGTERM'],
    ]);
  });

  it('is replaced after it crashes, which does not end the process', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = engine(TIMEOUT_MS);
    expect((await service.validate(conforming)).valid).toBe(true);
    const first = workerOf(service)!;

    // As above: nothing in the worker handles this rejection, and its process ends.
    first.send(null as never);
    await ended(first);
    await expectToValidateAgain(service, first);
    // One line, with the error that ended it.
    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(/^SHACL validation worker ended between validations: TypeError\b/)],
    ]);
  });

  it('leaves the worker that replaced it alone, and an end that a validation answered for is logged once', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = engine(1500);
    expect((await service.validate(conforming)).valid).toBe(true);
    const first = workerOf(service)!;
    await expect(service.validate(endless)).rejects.toMatchObject({
      response: { code: 'ValidationTimeout' },
    });
    expect((await service.validate(conforming)).valid).toBe(true);
    const second = workerOf(service)!;
    // The exit of the worker that the timeout stopped may come while the next one exists.
    await ended(first);
    expect(workerOf(service)).toBe(second);
    // The timeout's own line, and none for the end of the worker it stopped.
    const timedOut = [
      'SHACL validation exceeded its time limit of 1500 ms; its worker was stopped',
    ];
    expect(warn.mock.calls).toEqual([timedOut]);

    const interrupted = service.validate(endless);
    await new Promise((resolve) => setImmediate(resolve));
    const [refusal] = await Promise.allSettled([interrupted, stop(second)]);
    expect(refusal).toMatchObject({
      status: 'rejected',
      reason: { response: { code: 'ValidationEngineFailure', retryable: true } },
    });
    expect(warn.mock.calls).toEqual([
      timedOut,
      ['SHACL validation engine failure: Validation worker exited: SIGTERM'],
    ]);
  });

  it('is not reported when the service itself stops it', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = engine(TIMEOUT_MS);
    expect((await service.validate(conforming)).valid).toBe(true);
    const worker = workerOf(service)!;
    await service.onModuleDestroy();
    await ended(worker);
    expect(warn).not.toHaveBeenCalled();
  });

  it('is not replaced once the service stops, whatever validations still come', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = engine(TIMEOUT_MS);
    expect((await service.validate(conforming)).valid).toBe(true);
    const running = service.validate(endless);
    const queued = service.validate(conforming);
    await new Promise((resolve) => setImmediate(resolve));

    const stopping = service.onModuleDestroy();
    const during = service.validate(conforming);
    const outcomes = await Promise.allSettled([
      running,
      queued,
      during,
      stopping.then(() => service.validate(conforming)),
    ]);
    for (const outcome of outcomes)
      expect(outcome).toMatchObject({
        status: 'rejected',
        reason: { status: 503, response: { code: 'ValidationEngineFailure', retryable: true } },
      });
    expect(workerOf(service)).toBeUndefined();
  });
});
