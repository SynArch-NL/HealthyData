import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { escapeLogText } from '../src/common/log-text';

// A failure that reaches the catch of src/main.ts (its configuration, or the listener) logs the
// error's stack, or the value thrown as text, with its disguising characters escaped and its first
// line cut, as the other log lines do (#214); only it is cut at 4,096 characters, not 256, as the
// text is HD's and its configuration's. An error while Nest creates the modules is logged by Nest.

const start = vi.hoisted(() => ({ failure: undefined as unknown }));
vi.mock('../src/config/env.schema', async (actual) => ({
  ...(await actual<typeof import('../src/config/env.schema')>()),
  parseEnv: () => {
    throw start.failure;
  },
}));

/** Controls but line feed, format characters and separators: never raw in a log line. */
const RAW_DISGUISING = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/u;

const MESSAGE = `refused: x\u202e\n[Nest] forged ${'z'.repeat(5000)}`;
/** The message as a log line writes it: escaped, and cut to 4,096 characters with its prefix. */
const inLog = (prefix: string): string =>
  `${prefix}refused: x\\u202e\\u000a[Nest] forged ${'z'.repeat(4096 - prefix.length - 26)}…[truncated]`;

/** Starts HD with `failure` thrown on the way, and returns the line that src/main.ts logs. */
async function failedStart(failure: unknown): Promise<string> {
  start.failure = failure;
  const errors = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
  vi.resetModules();
  await import('../src/main.js');
  await vi.waitFor(() => expect(errors).toHaveBeenCalled());
  expect(errors.mock.calls).toEqual([[expect.any(String), undefined, 'Bootstrap']]);
  expect(process.exitCode).toBe(1);
  return String(errors.mock.calls[0]![0]);
}

// The import loads the whole application, which takes about a second.
describe('a failed start', { timeout: 30_000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it("logs the error's stack with its message on one line, escaped and cut", async () => {
    const line = await failedStart(new Error(MESSAGE));

    expect(line).not.toMatch(RAW_DISGUISING);
    const [first, ...frames] = line.split('\n');
    expect(first).toBe(inLog('Error: '));
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) expect(frame).toMatch(/^ {4}at /);
  });

  it('logs a value that is no error as text, escaped and cut', async () => {
    const line = await failedStart(MESSAGE);

    expect(line).toBe(inLog(''));
  });

  it('logs the whole error of an invalid configuration, which names every problem on one line', async () => {
    const { parseEnv } = await vi.importActual<typeof import('../src/config/env.schema')>(
      '../src/config/env.schema',
    );
    let invalid: unknown;
    try {
      parseEnv({
        NODE_ENV: 'production',
        PORT: 'abc',
        TRIPLE_MUTATION_TOKEN: 'old',
        DB_SSL: 'true',
      });
    } catch (error: unknown) {
      invalid = error;
    }
    expect(invalid).toBeInstanceOf(Error);
    const header = Error.prototype.toString.call(invalid);
    expect(header.length).toBeGreaterThan(256);

    const line = await failedStart(invalid);
    expect(line.split('\n')[0]).toBe(escapeLogText(header));
    expect(line).toContain('unset TRIPLE_MUTATION_TOKEN');
    expect(line).toContain('DB_SSL');
  });
});
