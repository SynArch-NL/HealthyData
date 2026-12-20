import type { ChildProcess } from 'node:child_process';
import { Logger } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { APP_CONFIG } from '../../src/config/config.constants';
import { parseEnv } from '../../src/config/env.schema';
import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { CoreDatasetRepository, type CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';

// The validation process over its life (#145). It has one listener for each of its events for as long
// as it lives, so that an `error` between two validations, or after a timeout, has one too. Nest runs
// onModuleDestroy before it closes the HTTP server: a validation that waits in the queue then, or that
// a request still brings, must not start a worker that nothing would stop.

const spawned = vi.hoisted(() => [] as ChildProcess[]);
vi.mock('node:child_process', async (actual) => {
  const module = await actual<typeof import('node:child_process')>();
  return {
    ...module,
    spawn: (...args: Parameters<typeof module.spawn>) => {
      const child = module.spawn(...args);
      spawned.push(child);
      return child;
    },
  };
});

const EX = 'https://shutdown.test/';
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
/** Never ends: the overlapping alternatives backtrack exponentially; only a time limit bounds it. */
const endless = dataset('^(a|a)*$', 'a'.repeat(200) + 'b');

const ended = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

afterEach(() => {
  for (const child of spawned.splice(0)) if (!ended(child)) child.kill('SIGKILL');
  vi.restoreAllMocks();
});

/** The application with the validation service, which starts no worker before its first validation. */
async function application(): Promise<NestFastifyApplication> {
  const module = await Test.createTestingModule({
    providers: [
      CoreValidationService,
      { provide: CoreDatasetRepository, useValue: {} },
      { provide: DatabaseService, useValue: {} },
      {
        provide: APP_CONFIG,
        useValue: parseEnv({
          DB_HOST: 'test',
          DB_NAME: 'test',
          DB_USER: 'test',
          DB_SSL_MODE: 'disable',
          NODE_ENV: 'test',
          TLS_MODE: 'off',
          AUTH_DISABLED: 'true',
          SHACL_MUTATION_TIMEOUT_MS: '60000',
        }),
      },
    ],
  }).compile();
  const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.init();
  return app;
}

/** How many listeners the process has for each of its events. */
const listeners = (child: ChildProcess) =>
  Object.fromEntries(
    (['message', 'error', 'close', 'exit'] as const).map((event) => [
      event,
      child.listenerCount(event),
    ]),
  );

describe('the validation process', () => {
  it('has one listener for each of its events, during a validation and between validations', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const app = await application();
    const service = app.get(CoreValidationService);
    expect((await service.validate(conforming)).valid).toBe(true);
    const [worker] = spawned;
    const once = { message: 1, error: 1, close: 1, exit: 0 };
    expect(listeners(worker!)).toEqual(once);

    const running = service.validate(endless);
    await new Promise((resolve) => setImmediate(resolve));
    expect(listeners(worker!)).toEqual(once);
    await app.close();
    await expect(running).rejects.toMatchObject({ status: 503 });
  });

  it('has ended when onModuleDestroy returns', async () => {
    const app = await application();
    const service = app.get(CoreValidationService);
    expect((await service.validate(conforming)).valid).toBe(true);
    const [worker] = spawned;
    await service.onModuleDestroy();
    // No other wait: onModuleDestroy waits for the end of the process itself.
    expect(ended(worker!)).toBe(true);
    await app.close();
  });
});

describe('the application with validations in its queue', () => {
  it('closes, answers them with a retryable 503, and leaves no validation process behind', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const app = await application();
    const service = app.get(CoreValidationService);
    expect((await service.validate(conforming)).valid).toBe(true);
    expect(spawned).toHaveLength(1);

    // One validation runs in the worker, two wait behind it in the queue.
    const running = service.validate(endless);
    const queued = [service.validate(conforming), service.validate(conforming)];
    await new Promise((resolve) => setImmediate(resolve));
    const closing = app.close();
    // A request that the HTTP server still takes while the application closes.
    const late = service.validate(conforming);
    const outcomes = await Promise.allSettled([running, ...queued, late]);
    await closing;

    for (const outcome of outcomes)
      expect(outcome).toMatchObject({
        status: 'rejected',
        reason: { status: 503, response: { code: 'ValidationEngineFailure', retryable: true } },
      });
    await expect(service.validate(conforming)).rejects.toMatchObject({ status: 503 });
    // The one worker ended with the application, and none was started after it.
    expect(spawned).toHaveLength(1);
    expect(spawned.every(ended)).toBe(true);
  });
});
