import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

// A start of HD (src/main.ts) that fails logs the error's stack, or the value thrown as text, with
// its disguising characters escaped and its first line cut, as the other log lines do (#214).

const start = vi.hoisted(() => ({ failure: undefined as unknown }));
vi.mock('../src/config/env.schema', async (actual) => ({
  ...(await actual<typeof import('../src/config/env.schema')>()),
  parseEnv: () => {
    throw start.failure;
  },
}));

/** Controls but line feed, format characters and separators: never raw in a log line. */
const RAW_DISGUISING = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/u;

const MESSAGE = `refused: x\u202e\n[Nest] forged ${'z'.repeat(300)}`;
/** The message as a log line writes it: escaped, and cut to 256 characters with what precedes it. */
const inLog = (prefix: string): string =>
  `${prefix}refused: x\\u202e\\u000a[Nest] forged ${'z'.repeat(256 - prefix.length - 26)}…[truncated]`;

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

describe('a failed start', () => {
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
});
