import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import {
  CoreValidationService,
  ProcessErrorOutput,
  workerEnvironment,
} from '../../src/validation/shacl/core-validation.service';
import { parseEnv } from '../../src/validation/env.schema';

// The validation runs in a child process of HD (ADR 0012), so that running out of its heap ends that
// process and not HD (#248).

const spawned = vi.hoisted(() => [] as SpawnOptions[]);
/** A command that replaces Node's for the next process, which then does not start. */
const missing = vi.hoisted(() => ({ command: undefined as string | undefined }));
vi.mock('node:child_process', async (actual) => {
  const module = await actual<typeof import('node:child_process')>();
  return {
    ...module,
    spawn: (command: string, args: string[], options: SpawnOptions) => {
      spawned.push(options);
      const replaced = missing.command;
      missing.command = undefined;
      return module.spawn(replaced ?? command, args, options);
    },
  };
});

const EX = 'https://process.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const iri = (value: string) => ({ type: 'iri' as const, value });
const string = (value: string) => ({
  type: 'literal' as const,
  value,
  datatype: 'http://www.w3.org/2001/XMLSchema#string',
});
/** A shape that every resource has an ex:p of type xsd:string, and `resources` resources. */
function dataset(resources: number): CoreTriple[] {
  const rows: [string, string, ReturnType<typeof iri> | ReturnType<typeof string>][] = [
    [`${EX}S`, `${SH}targetClass`, iri(`${EX}C`)],
    [`${EX}S`, `${SH}property`, iri(`${EX}P`)],
    [`${EX}P`, `${SH}path`, iri(`${EX}p`)],
    [`${EX}P`, `${SH}datatype`, iri('http://www.w3.org/2001/XMLSchema#string')],
  ];
  for (let r = 0; r < resources; r++) {
    rows.push([`${EX}r${r}`, 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type', iri(`${EX}C`)]);
    rows.push([`${EX}r${r}`, `${EX}p`, string(`value ${r}`)]);
  }
  return rows.map(([subject, predicate, object], index) => ({
    id: String(index + 1),
    subject: iri(subject),
    predicate: iri(predicate),
    object,
  }));
}

const services: CoreValidationService[] = [];
function engine(env: Record<string, string> = {}): CoreValidationService {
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
      SHACL_MAX_DATA_TRIPLES: '1000000',
      ...env,
    }),
  );
  services.push(service);
  return service;
}
afterEach(async () => {
  for (const service of services.splice(0)) await service.onModuleDestroy();
  spawned.splice(0);
  vi.restoreAllMocks();
});
const workerOf = (service: CoreValidationService) =>
  (service as unknown as { worker: ChildProcess | undefined }).worker;

describe('the validation process', () => {
  it('answers 503 ValidationResourceLimit when it runs out of its heap, and HD goes on', async () => {
    const service = engine({ SHACL_WORKER_MAX_OLD_GENERATION_MB: '64' });
    expect((await service.validate(dataset(10))).valid).toBe(true);
    const first = workerOf(service)!;

    // V8 ends a process that runs out of its heap; in a worker thread it could end HD's (#248).
    await expect(service.validate(dataset(200_000))).rejects.toMatchObject({
      status: 503,
      response: { code: 'ValidationResourceLimit', retryable: false },
    });
    expect(first.signalCode ?? first.exitCode).not.toBeNull();
    expect((await service.validate(dataset(10))).valid).toBe(true);
    expect(workerOf(service)).not.toBe(first);
  }, 60_000);

  it('gets the heap of the setting and the stack of a worker thread', async () => {
    const service = engine({ SHACL_WORKER_MAX_OLD_GENERATION_MB: '256' });
    await service.validate(dataset(1));
    expect(workerOf(service)!.spawnargs.slice(1)).toEqual([
      '--max-old-space-size=256',
      '--stack-size=3904',
      '-',
    ]);
  });

  it('gets none of HD’s settings, only the time zone and the locale', async () => {
    vi.stubEnv('DB_PASSWORD', 'not-for-the-worker');
    vi.stubEnv('TZ', 'Europe/Amsterdam');
    const service = engine();
    await service.validate(dataset(1));
    expect(spawned).toHaveLength(1);
    const env = spawned[0]!.env!;
    expect(env).not.toHaveProperty('DB_PASSWORD');
    expect(env.TZ).toBe('Europe/Amsterdam');
    vi.unstubAllEnvs();

    expect(
      workerEnvironment({
        TZ: 'UTC',
        LANG: 'C.UTF-8',
        LC_ALL: 'C',
        DB_PASSWORD: 'x',
        AUTH_CLIENTS: 'x',
        NODE_OPTIONS: '--require x',
        PATH: '/usr/bin',
      }),
    ).toEqual({ TZ: 'UTC', LANG: 'C.UTF-8', LC_ALL: 'C' });
  });

  it('answers 503 once when it does not start, and the next validation starts one', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = engine();
    missing.command = '/nonexistent/node';
    await expect(service.validate(dataset(1))).rejects.toMatchObject({
      status: 503,
      response: { code: 'ValidationEngineFailure', retryable: false },
    });
    expect((await service.validate(dataset(1))).valid).toBe(true);
    // The failed start also fails the sending of the validation, which adds no second line.
    expect(warn.mock.calls).toEqual([
      ['SHACL validation engine failure: spawn /nonexistent/node ENOENT'],
    ]);
  });

  it('ends when its channel to HD closes, so that it does not outlive HD', async () => {
    const service = engine();
    await service.validate(dataset(1));
    const worker = workerOf(service)!;
    const closed = new Promise<number | null>((resolve) =>
      worker.once('exit', (code) => resolve(code)),
    );
    worker.disconnect();
    expect(await closed).toBe(0);
  });
});

describe('the standard error of a validation process', () => {
  const failure = (...chunks: string[]) => {
    const output = new ProcessErrorOutput();
    for (const chunk of chunks) output.add(chunk);
    return output.failure();
  };

  it('tells running out of the heap, also before a long native stack trace and across chunks', () => {
    const fatal =
      'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n';
    const frames =
      ' 1: 0xe48c12 node::OOMErrorHandler(char const*, v8::OOMDetails const&)\n'.repeat(200);
    expect(failure('<--- Last few GCs --->\n', fatal, frames)).toBe(
      'JavaScript heap out of memory',
    );
    expect(failure(fatal.slice(0, 50), fatal.slice(50) + frames)).toBe(
      'JavaScript heap out of memory',
    );
  });

  it('tells the error that ended it, or nothing', () => {
    expect(
      failure(
        "[stdin]:12\n    at x\n\nTypeError: Cannot destructure property 'triples' of 'null'\n    at y\n",
      ),
    ).toBe("TypeError: Cannot destructure property 'triples' of 'null'");
    expect(failure()).toBeUndefined();
    expect(failure('a warning\n')).toBeUndefined();
  });
});
